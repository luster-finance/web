import type { TransactionInstruction, PublicKey } from "@solana/web3.js"

import { emit, receipt as analyticsReceipt } from "../analytics/browser"
import { errorDetails } from "../errors"
import type { Intent } from "../nft"
import type { Session } from "../privy"
import type { Inventory } from "../v3/types"
import { freeDrawLabel } from "./draw-label"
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
  requestFailed?: boolean
  requestExpiry?: number
  serial?: number
  settleSigs?: { sig: string; receipt: string; serial: number; ours: boolean }[]
  verified?: DrawResult
}
type DrawStore = {
  intent?: DrawIntent
  draws: (DrawResult & { indexedSlot: number | null; at: number })[]
}
// Market: the draw panel, the prize pool and recent pulls. The page itself is server-rendered
// (src/market-page.tsx); this module fills its placeholders and runs the draw.
// Edition V3 draw: one of the 100 pre-minted coins leaves escrow for your wallet.
//   1. request  — you sign one transaction; the program records a receipt and asks ORAO VRF for randomness.
//   2. settle   — once ORAO has answered, anyone may settle the oldest open request (FIFO). The page settles
//                 the queue head with your signature until your own receipt has a serial.
//   3. verify   — the page re-derives the serial from ORAO's output, checks the asset's on-chain owner,
//                 and waits for the index to show the transfer, so Market and Profile agree.
import { Buffer } from "buffer"

import { decodeAsset } from "../../worker/v3/decode.ts"
import { clusters } from "../catalog.ts"
import { percent, poolOdds, type PoolOdds } from "../gacha/prizes.ts"
import { recordedDraw } from "../gacha/recorded-draw.ts"
import { displayYen as yen, setText } from "../i18n/browser"
import { asset } from "../inventory/v3.ts"
import { ensureIntent, fromHex } from "../nft.ts"
import { onSession, session, signIn, signTransaction } from "../privy.ts"
import { ago, h, loads } from "../ui.ts"
import {
  assetBySerial,
  events,
  freshness,
  inventory,
  refresh as refreshIndex,
  syncIfStale,
} from "../v3/api.ts"
import { loading, txLink } from "../v3/view.ts"
import { bindCoinGrid } from "./coin-grid"
import { openCoin } from "./coin-sheet.ts"
import { feeReserve, openDeposit, walletBalance, readBalance } from "./deposit"
import { fairness, recentPulls, resultCard, stage, type Beat } from "./machine.ts"
import { guide, seenGuide } from "./onboarding"
import { openSheet, type Sheet } from "./sheet.ts"

globalThis.Buffer ??= Buffer
export function classify(value: unknown) {
  const error = errorDetails(value)
  const text = [error?.message, ...error.logs].join("\n")
  if (/reject|denied|cancel|User rejected/i.test(text) || error?.code === 4001) return "rejected"
  if (/insufficient\s*(funds|lamports)|prior credit|Attempt to debit/i.test(text)) return "noFunds"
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
  let fromCoin = false
  let drawAfterLogin = false
  try {
    const stamp = Number(sessionStorage.getItem("luster-open-free"))
    sessionStorage.removeItem("luster-open-free")
    const elapsed = Date.now() - stamp
    fromCoin =
      stamp > 0 &&
      elapsed >= 0 &&
      elapsed < 30000 &&
      /^(?:\/market|\/coins\/\d+)\/?$/.test(new URL(document.referrer).pathname) &&
      new URL(document.referrer).origin === location.origin
  } catch {}
  const idle = [...stageBox.children]
  const free = slot<HTMLInputElement>("free")

  document.addEventListener("luster-display", () => {
    paint()
    render()
  })
  let snapshot: Inventory | null = null,
    odds: PoolOdds | null = null,
    store: DrawStore | null = null,
    key: string | null = null,
    busy: string | null = null,
    notice: { text: string; tone: string; link?: Node } | null = null,
    phase = "idle",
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
  const live = () => (snapshot?.index.pool ? new Set(snapshot.index.pool.availableSerials) : null)
  const showCoin = (serial: number) =>
    openCoin(serial, live(), () => {
      machine.scrollIntoView({ block: "center" })
      machine.querySelector("button")?.focus({ preventScroll: true })
    })

  const paintGrid = bindCoinGrid()
  const drawBar = slot("draw-bar")
  const stickyButton = drawBar.querySelector("button")!
  stickyButton.onclick = () => machine.querySelector("button")?.click()
  const observer = new IntersectionObserver(([entry]) => {
    drawBar.hidden = entry.isIntersecting || entry.boundingClientRect.bottom >= 0
  })
  observer.observe(machine)
  const drawAction = () => machine.querySelector("button")?.click()
  slot("m-guide").onclick = () =>
    guide(() => {
      free.checked = true
      render()
      drawAction()
    })
  document.addEventListener("luster-balance", render)
  free.addEventListener("change", render)
  const params = new URLSearchParams(location.search)
  const linked = Number(params.get("coin"))
  if (Number.isInteger(linked) && linked >= 1 && linked <= 100) showCoin(linked)
  else if (params.has("pay")) {
    free.checked = false
    void openPay()
  }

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
  const [{ Connection, PublicKey, Transaction, SendTransactionError }, v3, bs58] = await libraries()
  const {
    assetAddress,
    nextSettlement,
    poolAddress,
    readOracleOutput,
    readReceipt,
    receiptAddress,
    requestInstructions,
    selectSerial,
  } = v3
  const config = clusters.devnet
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
    fill(evBox, odds?.expectedJpy == null ? "—" : yen(odds.expectedJpy))
    if (odds)
      leftBox.replaceChildren(h("span", {}, String(odds.left)), h("small", {}, "/" + odds.size))
    else setText(leftBox, "—")
    leftBox.parentElement!.style.setProperty(
      "--remaining",
      odds ? percent(odds.left / odds.size) : "0%",
    )
    for (const row of document.querySelectorAll<HTMLElement>("[data-rate]")) {
      const tier = odds?.tiers.find((t) => t.id === row.dataset.rate)
      const rate = tier ? percent(tier.rate) : "—"
      fill(row.querySelector("b"), rate)
      fill(document.querySelector(`[data-legend="${row.dataset.rate}"]`), rate)
      const share = document.querySelector<HTMLElement>(`[data-share="${row.dataset.rate}"]`)
      if (share) share.style.width = rate
      const bar = row.querySelector<HTMLElement>(".rate-bar i")
      if (bar) bar.style.width = tier ? `${Math.max(tier.rate * 100, tier.rate > 0 ? 2 : 0)}%` : "0"
    }
    paintGrid(live())
  }

  async function loadIndex() {
    try {
      snapshot = await inventory({ limit: 1 })
      syncIfStale(snapshot.index, () => void loadIndex())
      const { index } = snapshot
      const state = freshness(index)
      fresh.className = "fresh " + state.tone
      fresh.title = state.text
      setText(
        fresh,
        !index.indexedAt
          ? "Not indexed yet"
          : (state.tone === "warn" ? "Index delayed, read " : "Updated ") + ago(index.ageMs),
      )
      odds = index.pool ? poolOdds(index.pool.availableSerials) : null
    } catch {
      snapshot = null
      odds = null
      fresh.className = "fresh warn"
      fresh.replaceChildren(
        h("span", {}, "Pool unavailable "),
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
    if (started) render()
  }

  // Recent pulls load on their own: a slow history read never holds back the pool, sign-in or a draw. Events of
  // every kind share the pages, so this reads on until it has eight settlements or three pages.
  async function loadRecent() {
    const current = recentLoad()
    try {
      const draws = []
      for (let page = 1, pages = 1; page <= Math.min(pages, 3) && draws.length < 8; page++) {
        const batch = await events({ page, limit: 50 })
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
        "Priced in yen, paid in a Solana token at the live CoinGecko rate. This ticket draws from the earlier V2 pool, which mints the coin on draw.",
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
    if (phase === "done" && drawn && !resultSheet?.body.querySelector("video"))
      showStage("reveal", `You drew ${asset(drawn).name}.`, drawn)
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
    const balance = walletBalance()
    const paying = !busy && !store?.intent && !free.checked
    setText(slot("m-price"), paying ? ticketAmount() : "Free")
    free.disabled = !!busy || !!store?.intent
    const cta = (label: Parameters<typeof h>[2], props: Record<string, unknown> = {}) =>
      h("button", { type: "button", className: "btn btn-primary btn-draw", ...props }, label)
    const lines: (Node | string)[] = []
    let button
    if (paying) {
      button = cta(`Pay ${ticketAmount()} with a token`, { onclick: () => void openPay() })
      lines.push(h("p", {}, "SOL, USDC and more at the live CoinGecko rate."))
    } else if (!s.ready) button = cta("Loading…", { disabled: true })
    else if (!s.authenticated) {
      const login = () =>
        signIn(() => {
          drawAfterLogin = true
          free.checked = true
          render()
        }).catch((error: unknown) => {
          notice = {
            tone: "error",
            text: error instanceof Error ? error.message : "Sign-in failed",
          }
          render()
        })
      button = cta("Sign in to draw", {
        onclick: () => (seenGuide() ? login() : guide(login)),
      })
      lines.push(
        s.error
          ? h("p", { className: "notice error", role: "alert" }, "Sign-in failed: " + s.error)
          : "",
      )
    } else if (!s.wallet) button = cta("Creating your wallet…", { disabled: true })
    else if (!started) button = cta("Loading…", { disabled: true })
    else {
      const left = odds?.left ?? null
      const short =
        balance != null && balance < feeReserve && (!store?.intent || store.intent.requestFailed)
      const label = store?.intent?.verified
        ? "Check the index again"
        : store?.intent?.requestSig && !store.intent.requestFailed
          ? "Continue this draw"
          : store?.intent
            ? "Retry the same draw"
            : phase === "done"
              ? "Draw again · Free"
              : "Draw one coin · Free"
      button =
        left === 0 && !store?.intent
          ? cta("All coins drawn", { disabled: true })
          : short
            ? cta("Add SOL to draw", { onclick: openDeposit })
            : cta(
                [
                  busy ? h("span", { className: "spinner", ariaHidden: "true" }) : "",
                  busy ??
                    (label === "Draw again · Free" || label === "Draw one coin · Free"
                      ? freeDrawLabel(phase === "done")
                      : label),
                ],
                {
                  className: "btn btn-primary btn-draw" + (busy ? " loading" : ""),
                  disabled: !!busy,
                  onclick: run,
                },
              )
      if (short) lines.push(h("p", { className: "fine" }, MESSAGES.noFunds))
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
    stickyButton.disabled = button.disabled
    stickyButton.replaceChildren(...[...button.childNodes].map((node) => node.cloneNode(true)))
    machine.replaceChildren(button, h("div", { className: "status" }, lines))
    if (
      (fromCoin || (drawAfterLogin && s.authenticated)) &&
      s.ready &&
      !button.disabled &&
      (!s.authenticated || (key && balance !== null))
    ) {
      fromCoin = false
      drawAfterLogin = false
      if (!store?.intent)
        queueMicrotask(() => {
          if (session().wallet?.address === s.wallet?.address && free.checked && !busy) drawAction()
        })
    }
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
      return render()
    }
    key = ["luster-v3", poolAddress.toBase58(), address].join(":")
    store = recall(key) ?? { draws: [] }
    store.draws ??= []
    const last = store.draws[0]
    if (!store.intent && last?.ownerOk && last.replayOk) {
      shown = {
        v: last,
        indexed: last.indexedSlot ? { slot: last.indexedSlot } : { pending: true },
      }
      drawn = last.serial
      phase = "done"
      notice = {
        tone: "ok",
        text: `You received ${last.name ?? asset(last.serial).name} in this draw.`,
      }
    }
    render()
    if (store.intent?.requestSig && !store.intent.requestFailed && !busy) void run() // a reload in the middle of a draw continues it
  }

  async function send(
    instructions: TransactionInstruction[],
    payer: PublicKey,
    label: string,
    beforeBroadcast?: (sig: string, expiry: number) => void,
  ) {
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
    beforeBroadcast?.(sig, lastValidBlockHeight)
    busy = label
    render()
    try {
      await connection.sendRawTransaction(signedBytes, { preflightCommitment: "confirmed" })
    } catch (error) {
      if (error instanceof SendTransactionError) {
        const logs = await error.getLogs(connection).catch(() => error.logs)
        throw Object.assign(new Error(error.message), {
          logs,
          preflightFailed: /simulation failed/i.test(error.message),
        })
      }
    }
    if (beforeBroadcast) return { sig, lastValidBlockHeight }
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
    if (import.meta.env.MODE === "design-review") {
      const { reviewDraw } = await import("../../scripts/design-review/machine")
      reviewDraw(() => reviewResult(true))
      return
    }
    notice = null
    const s = session()
    if (!s.wallet || !key || !store) return
    busy = "Loading…"
    render()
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
      if ((await connection.getGenesisHash()) !== config.genesisHash)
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
      const clearAttempt = () => {
        delete intent.requestSig
        delete intent.requestExpiry
        delete intent.requestFailed
        keep()
      }
      // Only an explicit retry may replace a definitively failed transaction.
      if (!existing && intent.requestFailed) clearAttempt()
      for (let poll = 0; !existing; poll++) {
        if (poll >= 120)
          throw new Error("The reservation is still unconfirmed. Continue this draw later.")
        if (!intent.requestSig) {
          phase = "requesting"
          await loadIndex()
          intent.before = snapshot
            ? {
                inEscrow: snapshot.counts.inEscrow,
                claimed: snapshot.counts.claimed,
                slot: snapshot.index.indexedSlot,
                available: snapshot.index.pool?.availableSerials ?? null,
              }
            : null
          keep()
          await send(
            await requestInstructions(connection, buyer, requestId),
            buyer,
            "Sealing your draw in the queue…",
            (sig, expiry) => {
              intent.requestSig = sig
              intent.requestExpiry = expiry
              if (!keep()) {
                delete intent.requestSig
                delete intent.requestExpiry
                throw new Error("Could not save the signed request. Nothing was sent.")
              }
            },
          )
        } else {
          const sig = intent.requestSig
          const {
            value: [status],
          } = await connection.getSignatureStatuses([sig], { searchTransactionHistory: true })
          if (
            status?.err &&
            (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")
          ) {
            existing = await readReceipt(connection, receipt)
            if (existing) break
            intent.requestFailed = true
            keep()
            const transaction = await connection
              .getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 })
              .catch(() => null)
            throw Object.assign(
              new Error("The reservation failed on chain: " + JSON.stringify(status.err)),
              { logs: transaction?.meta?.logMessages ?? [], sig },
            )
          }
          if (
            !status &&
            intent.requestExpiry &&
            (await connection.getBlockHeight("finalized")) > intent.requestExpiry
          ) {
            // Read the PDA again after finalized expiry, before reusing this exact request ID.
            existing = await readReceipt(connection, receipt)
            if (existing) break
            clearAttempt()
            continue
          }
        }
        phase = "waiting"
        busy = "Waiting for reservation confirmation…"
        render()
        existing = await readReceipt(connection, receipt)
        if (!existing) {
          await new Promise((resolve) => setTimeout(resolve, 2500))
          existing = await readReceipt(connection, receipt)
        }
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
        const next = existing ? await nextSettlement(connection, buyer) : null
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
      if (
        !existing.buyer.equals(buyer) ||
        !Buffer.from(existing.requestId).equals(Buffer.from(requestId))
      ) {
        throw new Error("The receipt does not match this wallet and request.")
      }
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
      if (!verified.ownerOk || !verified.replayOk)
        throw new Error("The draw settled but a check failed.")
      analyticsReceipt("confirm", "draw", intent.requestId)
      const saved = { ...verified, indexedSlot: null as number | null, at: Date.now() }
      record.store.draws.unshift(saved)
      delete record.store.intent
      keep()
      if (here()) {
        drawn = serial
        phase = "done"
        renderResult(verified, { pending: true })
        notice = {
          tone: "ok",
          text: `You received ${verified.name ?? asset.toBase58()} in this draw.`,
        }
      }
      // Ownership and ORAO prove the result now. The index only enriches its proof.
      void indexedTransfer(serial, buyer.toBase58()).then((indexed) => {
        if (indexed) {
          const latest = recall(record.key)
          const entry = latest?.draws.find((draw) => draw.receipt === verified.receipt)
          if (entry && latest) {
            entry.indexedSlot = indexed.slot
            try {
              localStorage.setItem(record.key, JSON.stringify(latest))
            } catch {}
            saved.indexedSlot = indexed.slot
          }
          if (here() && shown?.v.receipt === verified.receipt) renderResult(verified, indexed)
        }
        void loadIndex()
      })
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
      if (
        record.store.intent?.requestSig &&
        phase === "requesting" &&
        error &&
        typeof error === "object" &&
        "preflightFailed" in error &&
        error.preflightFailed
      ) {
        record.store.intent.requestFailed = true
        keep()
      }
      if (kind === "noFunds")
        notice.link = h(
          "button",
          { type: "button", className: "link-button", onclick: openDeposit },
          "Add SOL",
        )
      if (kind === "soldOut") {
        delete record.store.intent
        keep()
      }
      phase = record.store?.intent?.requestSig ? "waiting" : "idle"
    } finally {
      busy = null
      try {
        await readBalance(buyer.toBase58())
      } catch {}
      render()
    }
  }

  // Asks for one index run, then looks for this asset's transfer to the buyer in its indexed history.
  async function indexedTransfer(serial: number, buyer: string) {
    await refreshIndex({ force: true }).catch(() => {})
    for (let attempt = 0; attempt < 20; attempt++) {
      const data = await assetBySerial(serial).catch(() => null)
      const hit = data?.history?.find((h) => h.kind === "transfer" && h.to === buyer)
      if (hit && data?.asset?.owner === buyer)
        return { slot: hit.slot, from: hit.from, to: hit.to, signature: hit.signature }
      if (session().wallet?.address !== buyer) break
      await new Promise((resolve) => setTimeout(resolve, 3000))
    }
    return null
  }

  // The result opens once per draw as a sheet. Later calls (the index check) update it only while it is open.
  function openResult() {
    if (!shown) return
    const card = resultCard(shown.v, shown.indexed, snapshot?.counts.inEscrow ?? null, () => {
      resultSheet?.close()
      free.checked = true
      render()
      drawAction()
    })
    if (resultSheet?.dialog.open && resultSheet.body.querySelector(".result-card")) {
      const proof = card.querySelector<HTMLDetailsElement>("details.proof")
      if (proof && resultSheet.body.querySelector("details.proof[open]")) proof.open = true
      resultSheet.body.replaceChildren(card)
    } else {
      resultSheet?.close()
      resultSheet = openSheet("Your coin", card)
    }
  }
  function renderResult(v: DrawResult, indexed: Parameters<typeof resultCard>[1]) {
    const first = shown?.v.receipt !== v.receipt
    shown = { v, indexed }
    if (!first) {
      if (resultSheet?.dialog.open && !resultSheet.body.querySelector("video")) openResult()
      return
    }
    resultSheet?.close()
    resultSheet = null
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      openResult()
      return
    }
    const video = h("video", {
      className: "opening-video",
      muted: true,
      playsInline: true,
      defaultMuted: true,
      preload: "auto",
      src: matchMedia("(max-width: 767px)").matches
        ? "/gacha/opening-9x16.mp4"
        : "/gacha/opening-4x5.mp4",
    })
    const sheet = openSheet("Open your pack", [
      video,
      h(
        "button",
        { type: "button", className: "btn btn-secondary", onclick: () => finish() },
        "Show result",
      ),
    ])
    resultSheet = sheet
    const finish = () => {
      if (sheet.dialog.open && shown?.v.receipt === v.receipt) openResult()
    }
    video.onended = finish
    video.onerror = finish
    void video.play().catch((error: unknown) => {
      if (error instanceof DOMException && error.name === "NotAllowedError") video.controls = true
      else finish()
    })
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
  async function reviewResult(opening: boolean) {
    if (import.meta.env.MODE !== "design-review") return
    const { sample } = await import("../../scripts/design-review/data")
    if (store && key && !store.draws.some((entry) => entry.receipt === sample.receipt)) {
      store.draws.unshift({ ...sample, at: Date.now(), indexedSlot: sample.indexed.slot })
      localStorage.setItem(key, JSON.stringify(store))
    }
    drawn = sample.serial
    phase = "done"
    notice = { tone: "ok", text: `You received ${sample.name} in this draw.` }
    render()
    shown = null
    if (opening) renderResult(sample, sample.indexed)
    else {
      shown = { v: sample, indexed: sample.indexed }
      openResult()
    }
  }
  started = true
  early()
  onSession(onWallet)
  render()
  if (import.meta.env.MODE === "design-review") {
    const { startReview } = await import("../../scripts/design-review/machine")
    if (wallet) await readBalance(wallet)
    startReview({
      open: () => reviewResult(true),
      result: () => void reviewResult(false),
      ticket: () => {
        free.checked = false
        render()
        void openPay()
      },
    })
  }
}
