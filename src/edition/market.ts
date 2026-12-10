import type { TransactionInstruction, PublicKey } from "@solana/web3.js"

import { emit, receipt as analyticsReceipt } from "../analytics/browser"
import { errorDetails } from "../errors"
import type { Intent } from "../gacha/intent"
import type { Inventory } from "../inventory/types"
import type { Session } from "../privy"
type Before = { inEscrow: number; claimed: number; slot: number | null; available: number[] | null }
type DrawResult = {
  serial: number
  asset: string
  owner?: string
  name?: string
  uri?: string
  replayed: number | null
  receipt: string
  randomness: string
  sequence: number
  requestSig?: string
  settleSig: string | null
  before?: Before | null
  poolBefore?: number | null
  ownerOk: boolean
  replayOk: boolean
}
type DrawIntent = Intent & {
  receipt?: string
  before?: Before | null
  requestSig?: string
  serial?: number
  settleSigs?: { sig: string; receipt: string; serial: number; ours: boolean }[]
  verified?: DrawResult
}
type DrawStore = {
  intent?: DrawIntent
  draws: (DrawResult & { indexedSlot: number; at: number })[]
}
// Market: the draw panel, the prize pool and recent pulls. The page itself is server-rendered
// (src/market-page.tsx); this module fills its placeholders and runs the draw.
// Demo Collection draw: one of the 100 pre-minted coins leaves escrow for your wallet.
//   1. request  — you sign one transaction; the program records a receipt and asks ORAO VRF for randomness.
//   2. settle   — once ORAO has answered, anyone may settle the oldest open request (FIFO). The page settles
//                 the queue head with your signature until your own receipt has a serial.
//   3. verify   — the page re-derives the serial from ORAO's output, checks the asset's on-chain owner,
//                 and waits for the index to show the transfer, so Market and Profile agree.
import { Buffer } from "buffer"

import { decodeAsset } from "../../worker/inventory/decode.ts"
import { chain } from "../chain.ts"
import { ensureIntent, fromHex } from "../gacha/intent.ts"
import { formatRange, formatValue, machineOdds, type MachineOdds } from "../gacha/machine-odds.ts"
import { percent, poolOdds, type DesignId, type PoolOdds } from "../gacha/prizes.ts"
import { recordedDraw } from "../gacha/recorded-draw.ts"
import { NOT_SET } from "../gacha/values.ts"
import { displayYen as yen, setText } from "../i18n/browser"
import {
  assetBySerial,
  events,
  freshness,
  inventory,
  refresh as refreshIndex,
  readAfterRun,
} from "../inventory/api.ts"
import { asset, designs } from "../inventory/metadata.ts"
import { addressLink, indexTime, loading, txLink } from "../inventory/view.ts"
import { onLive, onLiveStatus, soon } from "../live/feed.ts"
import { overview } from "../market/api.ts"
import { solCompact, solShort } from "../market/fees.ts"
import type { ListingView } from "../market/types"
import { onSession, session, signIn, signTransaction } from "../privy.ts"
import { h, loads } from "../ui.ts"
import { openCoin } from "./coin-sheet.ts"
import { fairness, recentPulls, resultCard, stage, type Beat } from "./machine.ts"
import { openSheet, type Sheet } from "./sheet.ts"

globalThis.Buffer ??= Buffer
const FAUCET = "https://faucet.solana.com/"
const MIN_LAMPORTS = 10_000_000 // fees, rent for the receipt and the ORAO request

export function classify(value: unknown) {
  const error = errorDetails(value)
  const text = [error?.message, ...error.logs].join("\n")
  if (/reject|denied|cancel|User rejected/i.test(text) || error?.code === 4001) return "rejected"
  if (/insufficient (funds|lamports)|prior credit|Attempt to debit/i.test(text)) return "noFunds"
  if (/already in use/i.test(text)) return "alreadyRequested"
  if (/No available inventory|SoldOut|sold out/i.test(text)) return "soldOut"
  if (/blockhash not found|block height exceeded|expired/i.test(text)) return "expired"
  return null
}
const MESSAGES = {
  rejected: "Signature cancelled. Nothing was sent.",
  noFunds: "Add about 0.01 Devnet SOL for fees.",
  alreadyRequested: "This draw was already requested. Following it.",
  soldOut: "All 100 coins have been drawn.",
  expired: "The transaction expired. Press the button to retry the same draw.",
}

const slot = <T extends HTMLElement = HTMLElement>(id: string) => {
  const node = document.getElementById(id)
  if (!node) throw new Error(`Missing #${id}`)
  return node as T
}
// Puts a value into a placeholder of the same size.
const fill = (node: Element | null | undefined, text: string) => {
  if (!node) return
  setText(node, text)
  node.classList.remove("sk")
}

export default async function market() {
  const stageBox = slot("m-stage"),
    machine = slot("m-action"),
    evBox = slot("m-ev"),
    leftBox = slot("m-left"),
    recentBox = slot("m-recent"),
    fresh = slot("m-fresh")
  const idle = [...stageBox.children]
  const tickets = [...document.querySelectorAll<HTMLInputElement>("input[name=ticket]")]

  document.addEventListener("luster-display", () => {
    paint()
    render()
  })
  let snapshot: Inventory | null = null,
    odds: PoolOdds | null = null,
    published: MachineOdds | null = null,
    store: DrawStore | null = null,
    key: string | null = null,
    busy: string | null = null,
    notice: { text: string; tone: string; link?: Node } | null = null,
    phase = "idle",
    balance: number | null = null,
    wallet: string | null = null,
    drawn: number | null = null,
    stageKey = "",
    started = false,
    resultSheet: Sheet | null = null,
    shown: { v: DrawResult; indexed: Parameters<typeof resultCard>[1] } | null = null
  const recentLoad = loads()
  // One payment controller for the life of the page: closing and reopening the sheet shows the same one, so a
  // payment still confirming never runs beside a second controller writing the same saved request.
  const paid = h("div", { id: "machine", className: "pay" }, loading("Loading…"))
  const mine = h("div", { id: "mine" })
  let payMounted = false
  // Open listings, cheapest first (empty without the indexer). The cards show each design's floor.
  let listings: ListingView[] = []
  // Live feed state. Declared up here because the first index read runs before the draw code below is reached.
  let wired = false,
    feedUp = false
  const marketLoad = loads()
  const live = () => (snapshot?.index.pool ? new Set(snapshot.index.pool.availableSerials) : null)
  const showCoin = (serial: number) =>
    openCoin(
      serial,
      live(),
      () => {
        machine.scrollIntoView({ block: "center" })
        machine.querySelector("button")?.focus({ preventScroll: true })
      },
      () => new Set(listings.map((l) => l.serial)),
    )

  // The prize pool, the coin sheet and the pay sheet work before the Solana libraries have loaded.
  document.querySelector(".prizes")?.addEventListener("click", (event) => {
    const id = (event.target as Element).closest<HTMLElement>("[data-design]")?.dataset.design
    const index = designs.findIndex((d) => d.id === id)
    if (index < 0) return
    const pool = live()
    const serials = Array.from({ length: 10 }, (_, i) => index * 10 + i + 1)
    // A design with coins for sale opens on its cheapest listing, otherwise on a coin still in the pool.
    showCoin(
      listings.find((l) => serials.includes(l.serial))?.serial ??
        serials.find((n) => pool?.has(n)) ??
        serials[0],
    )
  })
  for (const input of tickets) input.addEventListener("change", render)
  const params = new URLSearchParams(location.search)
  const linked = Number(params.get("coin"))
  if (Number.isInteger(linked) && linked >= 1 && linked <= 100) showCoin(linked)
  else if (params.has("pay")) {
    for (const input of tickets) input.checked = input.value === "token"
    void openPay()
  }

  follow()
  void loadIndex()
  // Sign-in and the token ticket do not wait for the Solana libraries; drawing does (`started`).
  const early = onSession(() => {
    if (!started) render()
  })
  let loaded:
    | Promise<
        [
          typeof import("@solana/web3.js"),
          typeof import("../contracts/inventory-draw.ts"),
          typeof import("bs58").default,
        ]
      >
    | undefined
  const libraries = () =>
    (loaded ??= Promise.all([
      import("@solana/web3.js"),
      import("../contracts/inventory-draw.ts"),
      import("bs58").then((m) => m.default),
    ]))
  slot("m-how").addEventListener("click", async () => {
    if (published?.weighted) {
      openSheet("Published draw odds", [
        h("h2", {}, "Published draw odds"),
        h(
          "p",
          {},
          "The machine picks a nonempty tier by its published weight, then one available prize in that tier with equal probability.",
        ),
      ])
      return
    }
    const [, program] = await libraries()
    openSheet(
      "How a draw is decided",
      fairness({
        program: program.inventoryProgram.toBase58(),
        pool: program.poolAddress.toBase58(),
        collection: program.collectionAddress.toBase58(),
      }),
    )
  })
  // Development only: `/?preview=<beat>` shows one beat of the reveal from a recorded Devnet draw, so the
  // stage and the result can be reviewed without a wallet. It never sends anything.
  const beat = import.meta.env.DEV ? params.get("preview") : null
  // A signed-out visitor never downloads the Solana libraries: they load once the session has a wallet.
  await new Promise<void>((resolve) => {
    let off: (() => void) | undefined
    const stop = () => off?.()
    off = onSession((s) => {
      if (!s.wallet && !beat) return
      resolve()
      queueMicrotask(stop)
    })
  })
  const [{ Connection, PublicKey, Transaction, SendTransactionError }, inventoryClient, bs58] =
    await libraries()
  const {
    assetAddress,
    nextSettlement,
    poolAddress,
    readOracleOutput,
    readReceipt,
    receiptAddress,
    requestInstructions,
    selectSerial,
  } = inventoryClient
  const config = chain
  const connection = new Connection(config.rpc, {
    commitment: "confirmed",
    disableRetryOnRateLimit: true,
  })

  const recall = (storageKey: string): DrawStore | null => {
    try {
      return JSON.parse(localStorage.getItem(storageKey) ?? "null")
    } catch {
      return null
    }
  }

  // Coins left, expected value and drop rates go into the placeholders the server rendered.
  function paint() {
    if (published) return paintPublished(published)
    fill(evBox, odds?.expectedJpy == null ? "—" : yen(odds.expectedJpy))
    fill(leftBox, odds ? `${odds.left} of ${odds.size} coins left` : "Pool not read yet")
    for (const row of document.querySelectorAll<HTMLElement>("[data-rate]")) {
      const tier = odds?.tiers.find((t) => t.id === row.dataset.rate)
      paintRate(row, tier?.rate)
    }
    const left = new Map(
      odds?.tiers.flatMap((t) => t.designs.map((d) => [d.id as string, d.left.length])),
    )
    for (const card of document.querySelectorAll<HTMLElement>(".prize[data-design]"))
      paintLeft(card, left.get(card.dataset.design ?? ""))
  }
  function paintRate(row: HTMLElement, rate: number | undefined) {
    fill(row.querySelector("b"), rate == null ? "—" : percent(rate))
    const bar = row.querySelector<HTMLElement>(".rate-bar i")
    if (bar) bar.style.width = rate == null ? "0" : `${Math.max(rate * 100, rate > 0 ? 2 : 0)}%`
  }
  function paintLeft(card: HTMLElement, n: number | undefined) {
    fill(card.querySelector(".prize-left"), n == null ? "—" : n ? `${n} of 10 left` : "All drawn")
    card.classList.toggle("gone", n === 0)
  }
  // With the indexer, every number in the panel and on the cards is what the pool's machine publishes: its
  // tier weights, and the values it declares in its own currency. The demo yen values are replaced, and a value
  // the machine does not declare reads "Not set".
  function paintPublished(m: MachineOdds) {
    const text = (el: Element | null, value: string) => {
      if (el && el.textContent !== value) setText(el, value)
    }
    fill(evBox, m.expected == null || !m.currency ? NOT_SET : formatValue(m.expected, m.currency))
    fill(leftBox, `${m.left} of ${m.size} coins left`)
    for (const row of document.querySelectorAll<HTMLElement>("[data-rate]")) {
      const tier = m.tiers.find((t) => t.id === row.dataset.rate)
      paintRate(row, tier?.rate)
      text(
        row.querySelector(".rate-range"),
        formatRange(tier?.declared ?? null, m.currency) ?? NOT_SET,
      )
    }
    for (const card of document.querySelectorAll<HTMLElement>(".prize[data-design]")) {
      const design = m.designs.get(card.dataset.design as DesignId)
      paintLeft(
        card,
        m.weighted
          ? snapshot?.index.pool?.availableSerials.filter(
              (serial) => asset(serial).design === card.dataset.design,
            ).length
          : design?.left,
      )
      text(
        card.querySelector(".prize-row b"),
        formatRange(design?.declared ?? null, m.currency) ?? NOT_SET,
      )
    }
    text(
      document.querySelector(".pool-head p"),
      m.tiers.some((tier) => tier.declared)
        ? `Values declared by the machine, in ${m.currency?.symbol}`
        : "The machine declares no values",
    )
  }

  // One floor chip per design with coins for sale, inside the card: nothing else on the page moves.
  function paintFloors() {
    const floor = new Map<string, { price: string; count: number }>()
    for (const listing of listings) {
      const id = asset(listing.serial).design
      const seen = floor.get(id)
      if (seen) seen.count++
      else floor.set(id, { price: listing.price, count: 1 })
    }
    for (const card of document.querySelectorAll<HTMLElement>(".prize[data-design]")) {
      const entry = floor.get(card.dataset.design ?? "")
      const chip = card.querySelector(".prize-floor")
      if (!entry) chip?.remove()
      else {
        const next = h(
          "span",
          {
            className: "prize-floor",
            title: `${entry.count} for sale, from ${solShort(entry.price)} SOL`,
          },
          h("span", { className: "floor-label" }, "From "),
          h("b", {}, solCompact(entry.price)),
          " SOL",
        )
        if (chip) chip.replaceWith(next)
        else card.append(next)
      }
    }
  }
  async function loadMarket() {
    const current = marketLoad()
    try {
      const data = await overview()
      if (!current()) return
      listings = data.listings
      paintFloors()
      // An open coin sheet marks the serials that are for sale.
      document.dispatchEvent(new Event("luster:listings"))
    } catch {}
  }

  function showFresh() {
    if (!snapshot) return
    const { index } = snapshot
    if (!index.live) {
      fresh.className = "fresh"
      fresh.removeAttribute("title")
      fresh.replaceChildren(indexTime(index))
      return
    }
    const lost = wired && !feedUp
    fresh.className = lost ? "fresh pending" : "fresh ok live"
    fresh.title = freshness(index).text
    setText(fresh, lost ? "Reconnecting…" : "Up to date")
  }
  // With the indexer, the page follows the live feed: stock, odds, expected value and recent pulls update
  // when a draw lands, floors when a listing or a sale does. A rollback or a feed reset re-reads everything.
  function follow() {
    if (wired) return
    wired = true
    const index = soon(() => void loadIndex())
    const market = soon(() => void loadMarket())
    onLive((change) => {
      const all = change.action !== "update"
      if (all || change.kinds.some((k) => ["pool", "prize", "draw", "tier"].includes(k))) index()
      if (all || change.kinds.some((k) => ["listing", "sale", "market"].includes(k))) market()
    })
    onLiveStatus((up) => {
      feedUp = up
      showFresh()
    })
  }

  async function loadIndex() {
    if (!fresh.isConnected) return
    let canRequest = false
    try {
      const hadLive = !!snapshot?.index.live
      snapshot = await inventory({ limit: 1 })
      readAfterRun(snapshot.index, loadIndex)
      const { index } = snapshot
      if (index.live && !hadLive) void loadMarket()
      showFresh()
      published =
        index.machine && index.pool ? machineOdds(index.machine, index.pool.availableSerials) : null
      odds = !published && index.pool ? poolOdds(index.pool.availableSerials) : null
      canRequest = !index.live || (!!published && !published.weighted)
    } catch {
      odds = null
      published = null
      snapshot = null
      fresh.removeAttribute("title")
      fresh.className = "fresh warn"
      fresh.replaceChildren(
        h("span", {}, "Index unavailable "),
        h(
          "button",
          { type: "button", className: "link-button", onclick: () => void loadIndex() },
          "Retry",
        ),
      )
    }
    paint()
    void loadRecent()
    // Coins may have left the pool since the controls were drawn (sold out, queue length).
    if (started || published?.weighted) render()
    return canRequest
  }

  // Recent pulls load on their own: a slow history read never holds back the pool, sign-in or a draw. Events of
  // every kind share the pages, so this reads on until it has eight settlements or three pages.
  async function loadRecent() {
    const current = recentLoad()
    try {
      const draws = []
      for (let page = 1, pages = 1; page <= Math.min(pages, 3) && draws.length < 8; page++) {
        const batch = await events({ page, limit: 50 })
        if (
          !batch.index.indexedAt ||
          (!batch.total &&
            (batch.index.historyError || batch.index.scanning || batch.index.backlog))
        ) {
          if (current())
            recentBox.replaceChildren(
              h("li", { className: "pull-note" }, "Recent pulls unavailable."),
            )
          return
        }
        pages = batch.pages
        for (const e of batch.items)
          if (e.kind === "settle" && e.ok && e.serials.length === 1)
            draws.push({ signature: e.signature, serial: e.serials[0], blockTime: e.blockTime })
      }
      if (current()) recentBox.replaceChildren(...recentPulls(draws.slice(0, 8), showCoin))
    } catch {
      if (current())
        recentBox.replaceChildren(h("li", { className: "pull-note" }, "Recent pulls unavailable."))
    }
  }

  // The token ticket: the yen price paid in a Solana token at a CoinGecko quote (src/live-paid.ts).
  function ticketAmount() {
    return slot("ticket-price").textContent ?? "—"
  }
  async function openPay() {
    openSheet("Pay with a token", [
      h("h2", {}, `Pay ${ticketAmount()} with any token`),
      h(
        "p",
        { className: "fine" },
        "Pay the yen ticket price in a Solana token at the CoinGecko rate. Your draw transfers one coin from the prize pool.",
      ),
      paid,
      h("details", { className: "paid-mine" }, h("summary", {}, "Your paid draws"), mine),
    ])
    if (payMounted) return
    payMounted = true
    try {
      const m = await import("../live-paid.ts")
      m.mountLivePaid("devnet", { machine: paid, mine })
    } catch (error) {
      console.error(error)
      payMounted = false
      setText(paid, "The ticket could not load. Close this and try again.")
    }
  }

  // The stage is rebuilt only when its beat changes, so re-rendering the controls never restarts its motion.
  function showStage(beat: Beat | null, text = "", serial?: number | null) {
    const next = beat ? `${beat}:${serial ?? ""}` : ""
    if (next !== stageKey) {
      stageKey = next
      stageBox.replaceChildren(...(beat ? [stage(beat, text, serial)] : idle))
    } else if (beat) setText(stageBox.querySelector(".reveal-text")!, text)
  }

  function renderStage() {
    const intent = store?.intent
    if (phase === "done" && drawn) showStage("reveal", `You drew ${asset(drawn).name}.`, drawn)
    else if (phase === "verifying" && intent?.serial)
      showStage("reveal", busy ?? "Verifying the result…", intent.serial)
    else if (phase === "settling" || phase === "verifying")
      showStage("handover", busy ?? "Transferring your coin…")
    else if (phase === "waiting" && busy) showStage("randomness", busy)
    else if (phase === "requesting") showStage("sealed", busy ?? "Sealing your draw in the queue…")
    else if (intent?.requestSig) showStage("sealed", "Your draw is in the queue.")
    else showStage(null)
  }

  // Always one button and one status block of fixed minimum height, whatever the session says.
  function render() {
    renderStage()
    const s = session()
    const paying = !busy && !store?.intent && tickets.some((i) => i.checked && i.value === "token")
    for (const input of tickets) input.disabled = !!busy
    const cta = (label: Node | string | (Node | string)[], props: Record<string, unknown> = {}) =>
      h("button", { type: "button", className: "btn btn-primary btn-draw", ...props }, label)
    const lines: (Node | string)[] = []
    let button
    if (published?.weighted && !store?.intent) {
      button = cta("Weighted draws unavailable", { disabled: true })
      lines.push(h("p", {}, "Showing the weighted machine’s published odds."))
      for (const input of tickets) input.disabled = true
    } else if (paying) {
      button = cta(`Pay ${ticketAmount()} with a token`, { onclick: () => void openPay() })
      lines.push(h("p", {}, "SOL, USDC and more at the live CoinGecko rate."))
    } else if (!s.ready) button = cta("Loading…", { disabled: true })
    else if (!s.authenticated) {
      button = cta("Sign in to draw", { onclick: () => signIn().catch(() => {}) })
      lines.push(
        s.error
          ? h("p", { className: "notice error", role: "alert" }, "Sign-in failed: " + s.error)
          : h("p", {}, "Email or Solana wallet. Privy creates a Devnet wallet for you."),
      )
    } else if (!s.wallet) button = cta("Creating your wallet…", { disabled: true })
    else if (!started) button = cta("Loading…", { disabled: true })
    else {
      const left = (published ?? odds)?.left ?? null
      const short = balance != null && balance < MIN_LAMPORTS && !store?.intent
      const label = store?.intent?.verified
        ? "Check the index again"
        : store?.intent?.requestSig
          ? "Continue this draw"
          : store?.intent
            ? "Retry the same draw"
            : phase === "done"
              ? "Draw again"
              : "Draw one coin"
      button =
        left === 0 && !store?.intent
          ? cta("All coins drawn", { disabled: true })
          : cta(
              [busy ? h("span", { className: "spinner", ariaHidden: "true" }) : "", busy ?? label],
              {
                className: "btn btn-primary btn-draw" + (busy ? " loading" : ""),
                disabled: !!busy || short,
                onclick: run,
              },
            )
      lines.push(
        short
          ? h(
              "p",
              { className: "notice warn" },
              MESSAGES.noFunds + " ",
              h(
                "a",
                { className: "ext", href: FAUCET, target: "_blank", rel: "noopener noreferrer" },
                "Get Devnet SOL ↗",
              ),
            )
          : h(
              "p",
              { className: "wallet-line" },
              addressLink(s.wallet.address),
              balance != null ? ` · ${(balance / 1e9).toFixed(4)} SOL` : "",
            ),
      )
    }
    if (notice && !paying)
      lines.push(
        h(
          "p",
          {
            className: "notice " + (notice.tone ?? ""),
            role: notice.tone === "error" ? "alert" : "status",
          },
          notice.text,
          notice.link ?? "",
          shown
            ? h(
                "button",
                { type: "button", className: "link-button", onclick: () => openResult() },
                "Details",
              )
            : "",
        ),
      )
    if (store?.intent?.requestSig && !paying)
      lines.push(h("p", {}, "Request ", txLink(store.intent.requestSig)))
    machine.replaceChildren(button, h("div", { className: "status" }, lines))
  }

  async function onWallet(s: Session) {
    const address = s.wallet?.address ?? null
    if (address === wallet) return render()
    wallet = address
    // A finished reveal belongs to the wallet that drew it.
    drawn = null
    shown = null
    resultSheet?.close()
    if (!busy) {
      phase = "idle"
      notice = null
    }
    if (!address) {
      key = null
      store = null
      balance = null
      return render()
    }
    key = ["luster-inventory", poolAddress.toBase58(), address].join(":")
    store = recall(key) ?? { draws: [] }
    store.draws ??= []
    render()
    try {
      balance = await connection.getBalance(new PublicKey(address))
    } catch {}
    render()
    if (store.intent?.requestSig && !busy) void run() // a reload in the middle of a draw continues it
  }

  async function send(instructions: TransactionInstruction[], payer: PublicKey, label: string) {
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed")
    const tx = new Transaction({ feePayer: payer, blockhash, lastValidBlockHeight }).add(
      ...instructions,
    )
    busy = "Confirm in your wallet…"
    render()
    const signedBytes = await signTransaction(
      tx.serialize({ requireAllSignatures: false, verifySignatures: false }),
      payer.toBase58(),
    )
    const signed = Transaction.from(signedBytes)
    if (
      !signed.signature ||
      !signed.serializeMessage().equals(tx.serializeMessage()) ||
      !signed.verifySignatures()
    )
      throw new Error(
        "The wallet returned a transaction that differs from the one shown. Nothing was sent.",
      )
    const sig = bs58.encode(signed.signature)
    busy = label
    render()
    try {
      await connection.sendRawTransaction(signedBytes, { preflightCommitment: "confirmed" })
    } catch (error) {
      if (error instanceof SendTransactionError) {
        const logs = await error.getLogs(connection).catch(() => error.logs)
        throw Object.assign(new Error(error.message), { logs })
      }
    }
    for (let delay = 1000; ; delay = Math.min(delay * 1.5, 4000)) {
      const {
        value: [seen],
      } = await connection.getSignatureStatuses([sig])
      if (seen?.err)
        throw Object.assign(
          new Error("The transaction failed on chain: " + JSON.stringify(seen.err)),
          { sig },
        )
      if (["confirmed", "finalized"].includes(seen?.confirmationStatus ?? ""))
        return { sig, lastValidBlockHeight }
      if ((await connection.getBlockHeight("confirmed")) > lastValidBlockHeight)
        throw new Error("blockhash expired")
      await new Promise((r) => setTimeout(r, delay))
    }
  }

  async function run() {
    if (busy) return
    notice = null
    const s = session()
    if (!s.wallet || !key || !store) return
    const buyer = new PublicKey(s.wallet.address)
    // This run keeps writing to the record of the wallet it started with, even if the session changes meanwhile:
    // a sign-out must not erase the request ID of a draw that is already on chain.
    const record = { key, store }
    // When the same wallet is active again (it may have signed out and back in), the page shows this run's record.
    const keep = () => {
      if (key === record.key) store = record.store
      try {
        localStorage.setItem(record.key, JSON.stringify(record.store))
        return true
      } catch {
        return false
      }
    }
    try {
      if (config.genesisHash && (await connection.getGenesisHash()) !== config.genesisHash)
        throw new Error("The RPC is not Solana Devnet.")
      const fresh = !record.store.intent
      const intent: DrawIntent = ensureIntent(record.store, (bytes) =>
        crypto.getRandomValues(bytes),
      )
      if (!keep())
        throw new Error(
          "This browser could not save the draw’s request ID, so a reload could not resume it. Check private browsing or storage settings.",
        )
      if (fresh) {
        emit("operation_start", { operation: "draw", transaction_mode: "on_chain" })
        analyticsReceipt("remember", "draw", intent.requestId)
      }
      const requestId = fromHex(intent.requestId)
      const receipt = receiptAddress(buyer, requestId)
      intent.receipt = receipt.toBase58()

      // 1. Request (skipped when the receipt already exists: a retry never requests twice).
      let existing = await readReceipt(connection, receipt)
      if (!existing) {
        phase = "requesting"
        if (!(await loadIndex())) throw new Error("The Edition draw pool could not be confirmed.")
        intent.before = snapshot
          ? {
              inEscrow: snapshot.counts.inEscrow,
              claimed: snapshot.counts.claimed,
              slot: snapshot.index.indexedSlot,
              available: snapshot.index.pool?.availableSerials ?? null,
            }
          : null
        keep()
        const { sig } = await send(
          await requestInstructions(connection, buyer, requestId),
          buyer,
          "Sealing your draw in the queue…",
        )
        intent.requestSig = sig
        keep()
        existing = await readReceipt(connection, receipt)
      }

      // 2–3. Wait for ORAO, then settle the queue head until this receipt has a serial.
      for (let rounds = 0; !existing || existing.serial <= 0; rounds++) {
        if (rounds > 120)
          throw new Error(
            "Randomness is taking longer than usual. Your request is saved; press Continue later.",
          )
        phase = "waiting"
        busy = "Waiting for ORAO randomness…"
        render()
        const next = await nextSettlement(connection, buyer)
        if (next) {
          phase = "settling"
          const ours = next.receipt.equals(receipt)
          const { sig } = await send(
            [next.instruction],
            buyer,
            ours
              ? "Transferring your coin from the pool…"
              : "Settling an earlier draw in the queue first…",
          )
          intent.settleSigs = [
            ...(intent.settleSigs ?? []),
            { sig, receipt: next.receipt.toBase58(), serial: next.serial, ours },
          ]
          keep()
        } else await new Promise((r) => setTimeout(r, 2500))
        existing = await readReceipt(connection, receipt)
      }

      // 4. Verify: selection replay, on-chain owner, then the index.
      phase = "verifying"
      busy = "Verifying the result…"
      render()
      const serial = existing.serial
      const asset = assetAddress(serial)
      const randomness = existing.randomness
      const output = await readOracleOutput(connection, existing)
      const replayed = output ? selectSerial(output, existing.before) : null
      const info = await connection.getAccountInfo(asset)
      const core = info ? decodeAsset(new Uint8Array(info.data)) : null
      const settle = intent.settleSigs?.find((x) => x.ours)?.sig ?? null
      intent.serial = serial
      keep()
      const here = () => key === record.key
      if (here()) drawn = serial
      render() // the stage flips to the coin now; the result card follows once the flip has finished
      const verified = {
        serial,
        asset: asset.toBase58(),
        owner: core?.owner,
        name: core?.name,
        uri: core?.uri,
        replayed,
        receipt: receipt.toBase58(),
        randomness: randomness.toBase58(),
        sequence: existing.sequence,
        requestSig: intent.requestSig,
        settleSig: settle,
        before: intent.before,
        poolBefore: BigInt(existing.before.toString()).toString(2).replaceAll("0", "").length,
        ownerOk: core?.owner === buyer.toBase58(),
        replayOk: replayed === serial,
      }
      if (verified.ownerOk && verified.replayOk)
        analyticsReceipt("confirm", "draw", intent.requestId)
      if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
        await new Promise((r) => setTimeout(r, 1800))
      if (here()) renderResult(verified, null)
      // The index check reads the asset's own history, so it also works when another wallet settled this receipt.
      let indexed = await indexedTransfer(serial, buyer.toBase58())
      for (let i = 0; !indexed && i < 20; i++) {
        busy = "Waiting for the index to show the transfer…"
        render()
        await new Promise((r) => setTimeout(r, 3000))
        indexed = await indexedTransfer(serial, buyer.toBase58())
      }
      await loadIndex()
      if (here()) renderResult(verified, indexed ?? { pending: true })
      if (!indexed) {
        // Verified on chain, not yet in the index: keep the draw so the button checks the index again.
        intent.verified = verified
        keep()
        phase = "verifying"
        notice = {
          tone: "warn",
          text: `${verified.name} is yours on chain. The index has not recorded it yet.`,
        }
        return
      }
      phase = here() ? "done" : "idle"
      record.store.draws.unshift({ ...verified, indexedSlot: indexed.slot, at: Date.now() })
      delete record.store.intent
      keep()
      notice =
        verified.ownerOk && verified.replayOk
          ? {
              tone: "ok",
              text: `${verified.name} is yours. Verified.`,
            }
          : { tone: "error", text: "The draw settled but a check failed." }
    } catch (error) {
      console.error(error)
      const kind = classify(error)
      notice = {
        tone: kind === "rejected" ? "" : "error",
        text:
          (kind && MESSAGES[kind]) ??
          "The draw could not finish: " +
            (error instanceof Error ? error.message : String(error)) +
            ". Press the button to resume the same draw.",
      }
      if (kind === "noFunds")
        notice.link = h(
          "a",
          { className: "ext", href: FAUCET, target: "_blank", rel: "noopener noreferrer" },
          " Get Devnet SOL ↗",
        )
      if (kind === "soldOut") {
        delete record.store.intent
        keep()
      }
      phase = record.store?.intent?.requestSig ? "waiting" : "idle"
    } finally {
      busy = null
      try {
        balance = await connection.getBalance(buyer)
      } catch {}
      render()
    }
  }

  // Asks for one index run, then looks for this asset's transfer to the buyer in its indexed history.
  async function indexedTransfer(serial: number, buyer: string) {
    await refreshIndex({ force: true }).catch(() => {})
    const data = await assetBySerial(serial).catch(() => null)
    const hit = data?.history?.find((h) => h.kind === "transfer" && h.to === buyer)
    return hit && data?.asset?.owner === buyer
      ? { slot: hit.slot, from: hit.from, to: hit.to, signature: hit.signature }
      : null
  }

  // The result opens once per draw as a sheet. Later calls (the index check) update it only while it is open.
  function openResult() {
    if (!shown) return
    const card = resultCard(shown.v, shown.indexed, snapshot?.counts.inEscrow ?? null, () =>
      resultSheet?.close(),
    )
    if (resultSheet?.dialog.isConnected) resultSheet.body.replaceChildren(card)
    else resultSheet = openSheet("Your coin", card)
  }
  function renderResult(v: DrawResult, indexed: Parameters<typeof resultCard>[1]) {
    const first = shown?.v.receipt !== v.receipt
    shown = { v, indexed }
    if (first || resultSheet?.dialog.isConnected) openResult()
  }

  if (beat === "sealed" || beat === "randomness" || beat === "handover" || beat === "reveal") {
    const text = {
      sealed: "Your draw is in the queue.",
      randomness: "Waiting for ORAO randomness…",
      handover: "Transferring your coin from the pool…",
      reveal: `You drew ${recordedDraw.name}.`,
    }[beat]
    showStage(beat, text, recordedDraw.serial)
    machine.replaceChildren(
      h(
        "button",
        { type: "button", className: "btn btn-primary btn-draw", disabled: beat !== "reveal" },
        beat === "reveal" ? "" : h("span", { className: "spinner", ariaHidden: "true" }),
        beat === "reveal" ? "Draw again" : text,
      ),
      h(
        "div",
        { className: "status" },
        h(
          "p",
          { className: "notice", role: "status" },
          "Preview of a recorded draw. Nothing is sent.",
        ),
      ),
    )
    if (beat === "reveal") renderResult(recordedDraw, recordedDraw.indexed)
    return
  }
  started = true
  early()
  onSession(onWallet)
  render()
}
