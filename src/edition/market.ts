import type { TransactionInstruction, PublicKey } from "@solana/web3.js"

import { emit, receipt as analyticsReceipt } from "../analytics/browser"
import { errorDetails } from "../errors"
import type { Intent } from "../nft"
import type { Session } from "../privy"
import type { Inventory } from "../v3/types"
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
import { percent, poolOdds, prizeOf, type PoolOdds } from "../gacha/prizes.ts"
import { recordedDraw } from "../gacha/recorded-draw.ts"
import { displayYen as yen, setText } from "../i18n/browser"
import { ensureIntent, fromHex } from "../nft.ts"
import { onSession, session, signIn, signTransaction } from "../privy.ts"
import { h, loads } from "../ui.ts"
import {
  assetBySerial,
  events,
  inventory,
  refresh as refreshIndex,
  readAfterRun,
} from "../v3/api.ts"
import { loading, txLink } from "../v3/view.ts"
import { bindCoinGrid } from "./coin-grid"
import { openCoin } from "./coin-sheet.ts"
import { feeReserve, openDeposit, walletBalance, readBalance } from "./deposit"
import { pullItem, resultCard } from "./machine.ts"
import { presentPackReveal, type PackResult, type PackReveal } from "./pack-reveal"
import { openSheet } from "./sheet.ts"
import { ticker } from "./ticker"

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
  const machine = slot("m-action"),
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
    started = false,
    reveal: PackReveal | null = null,
    shown: { v: DrawResult; indexed: Parameters<typeof resultCard>[1] } | null = null
  let reviewContinuation: (() => void) | null = null
  let reviewSheet: ReturnType<typeof openSheet> | undefined
  const recentLoad = loads()
  // One payment controller for the life of the page: closing and reopening the sheet shows the same one, so a
  // payment still confirming never runs beside a second controller writing the same saved request.
  const paid = h("div", { id: "machine", className: "pay" }, loading("Loading…"))
  const mine = h("div", { id: "mine" })
  let payMounted = false
  const live = () => (snapshot?.index.pool ? new Set(snapshot.index.pool.availableSerials) : null)
  const showCoin = (serial: number) =>
    openCoin(serial, () => {
      machine.scrollIntoView({ block: "center" })
      machine.querySelector("button")?.focus({ preventScroll: true })
    })

  const pulls = ticker(recentBox, (draw) => pullItem(draw, showCoin))
  const paintGrid = bindCoinGrid()
  const drawBar = slot("draw-bar")
  const stickyButton = drawBar.querySelector("button")!
  stickyButton.onclick = () => machine.querySelector("button")?.click()
  const observer = new IntersectionObserver(([entry]) => {
    drawBar.hidden = entry.isIntersecting || entry.boundingClientRect.bottom >= 0
  })
  observer.observe(machine)
  const drawAction = () => machine.querySelector("button")?.click()
  document.addEventListener("luster-balance", render)
  const params = new URLSearchParams(location.search)
  const linked = Number(params.get("coin"))
  if (Number.isInteger(linked) && linked >= 1 && linked <= 100) showCoin(linked)
  // No control opens the token ticket any more; the retired /pay address and the Devnet payment test still do.
  else if (params.has("pay")) void openPay()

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
    if (!fresh.isConnected) return
    void loadRecent()
    try {
      snapshot = await inventory({ limit: 1 })
      readAfterRun(snapshot.index, loadIndex)
      fresh.replaceChildren()
      odds = snapshot.index.pool ? poolOdds(snapshot.index.pool.availableSerials) : null
    } catch {
      snapshot = null
      odds = null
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
      if (current()) pulls.show(draws.slice(0, 8))
    } catch {
      if (current()) pulls.note("Recent pulls unavailable.")
    }
  }

  // The token ticket: the yen price paid in a Solana token at a CoinGecko quote (src/live-paid.ts).
  function ticketAmount() {
    return slot("m-price").querySelector("s")?.textContent ?? "—"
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
    if (payMounted || import.meta.env.MODE === "design-review") return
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

  // Always one button and one status block of fixed minimum height, whatever the session says. The pack and the
  // panel keep their size in every state: progress shows only inside the button.
  function render() {
    const s = session()
    const balance = walletBalance()
    const cta = (label: Parameters<typeof h>[2], props: Record<string, unknown> = {}) =>
      h("button", { type: "button", className: "btn btn-primary btn-draw", ...props }, label)
    const lines: (Node | string)[] = []
    let button
    if (!s.ready) button = cta("Draw now", { disabled: true })
    else if (!s.authenticated) {
      // Signed out, the draw opens Privy, and the draw continues by itself once a wallet is ready.
      button = cta("Draw now", {
        onclick: () =>
          signIn(() => {
            drawAfterLogin = true
            render()
          }).catch((error: unknown) => {
            notice = {
              tone: "error",
              text: error instanceof Error ? error.message : "Sign-in failed",
            }
            render()
          }),
      })
      lines.push(
        s.error
          ? h("p", { className: "notice error", role: "alert" }, "Sign-in failed: " + s.error)
          : "",
      )
    } else if (!s.wallet || !started) button = cta("Draw now", { disabled: true })
    else {
      const continuation = import.meta.env.MODE === "design-review" ? reviewContinuation : null
      const left = odds?.left ?? null
      const short =
        !continuation &&
        balance != null &&
        balance < feeReserve &&
        (!store?.intent || store.intent.requestFailed)
      const label = continuation
        ? "Continue this draw"
        : store?.intent?.verified
          ? "Check the index again"
          : store?.intent?.requestSig && !store.intent.requestFailed
            ? "Continue this draw"
            : store?.intent
              ? "Retry the same draw"
              : "Draw now"
      button =
        left === 0 && !store?.intent && !continuation
          ? cta("All coins drawn", { disabled: true })
          : short
            ? cta("Draw now", { onclick: openDeposit })
            : cta(
                [
                  busy ? h("span", { className: "spinner", ariaHidden: "true" }) : "",
                  busy ?? label,
                ],
                {
                  className: "btn btn-primary btn-draw" + (busy ? " loading" : ""),
                  disabled: !!busy,
                  onclick: continuation ?? run,
                },
              )
      if (busy) lines.push(h("p", { className: "sr-only", role: "status" }, busy))
    }
    if (notice)
      lines.push(
        h(
          "p",
          {
            className: "notice " + (notice.tone ?? ""),
            role: notice.tone === "error" ? "alert" : "status",
          },
          notice.text,
          notice.link ?? "",
        ),
      )
    if (store?.intent?.requestSig)
      lines.push(h("p", {}, "Request ", txLink(store.intent.requestSig)))
    if (reveal?.playing) button.disabled = true
    stickyButton.disabled = button.disabled
    stickyButton.replaceChildren(...[...button.childNodes].map((node) => node.cloneNode(true)))
    // A balance or inventory read can finish between pointer-down and pointer-up.
    const current = machine.firstElementChild
    const status = h("div", { className: "status" }, lines)
    if (
      current instanceof HTMLButtonElement &&
      current.onclick === button.onclick &&
      current.isEqualNode(button)
    )
      machine.lastElementChild!.replaceWith(status)
    else machine.replaceChildren(button, status)
    if (
      (fromCoin || (drawAfterLogin && s.authenticated)) &&
      s.ready &&
      !button.disabled &&
      (!s.authenticated || (key && balance !== null))
    ) {
      fromCoin = false
      drawAfterLogin = false
      if (!store?.intent && !(import.meta.env.MODE === "design-review" && reviewContinuation))
        queueMicrotask(() => {
          if (session().wallet?.address === s.wallet?.address && !busy) drawAction()
        })
    }
  }

  async function onWallet(s: Session) {
    const address = s.wallet?.address ?? null
    if (address === wallet) return render()
    wallet = address
    if (import.meta.env.MODE === "design-review") {
      reviewContinuation = null
      reviewSheet?.close()
      reviewSheet = undefined
    }
    // A finished reveal belongs to the wallet that drew it.
    shown = null
    reveal?.close()
    reveal = null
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
    if (!store.intent && last?.ownerOk && last.replayOk) phase = "done"
    render()
    if (store.intent?.requestSig && !store.intent.requestFailed && !busy) void run() // a reload in the middle of a draw continues it
  }

  async function send(
    instructions: TransactionInstruction[],
    payer: PublicKey,
    label: string,
    beforeBroadcast?: (sig: string, expiry: number) => void,
    onSubmitted?: () => void,
  ) {
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed")
    const tx = new Transaction({ feePayer: payer, blockhash, lastValidBlockHeight }).add(
      ...instructions,
    )
    busy = "Confirm in your wallet…"
    render()
    // Queue settlement and replacement of an expired reservation can both need the wallet UI.
    const restoreOpening = reveal?.playing ? reveal.suspend() : undefined
    const signedBytes = await signTransaction(
      tx.serialize({ requireAllSignatures: false, verifySignatures: false }),
      payer.toBase58(),
    ).finally(restoreOpening)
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
      const submission = connection.sendRawTransaction(signedBytes, {
        preflightCommitment: "confirmed",
      })
      onSubmitted?.()
      await submission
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
    if (busy || reveal?.playing) return
    if (import.meta.env.MODE === "design-review") return reviewRun()
    notice = null
    const s = session()
    if (!s.wallet || !key || !store) return
    busy = "Loading…"
    render()
    const buyer = new PublicKey(s.wallet.address)
    // This run keeps writing to the record of the wallet it started with, even if the session changes meanwhile:
    // a sign-out must not erase the request ID of a draw that is already on chain.
    const record = { key, store }
    const outcome = Promise.withResolvers<PackResult | null>()
    let presented = false
    const submitted = (id: string) => {
      if (presented || key !== record.key || !machine.isConnected) return
      presented = true
      beginOpening(id, outcome.promise)
    }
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
      if (intent.requestSig && !intent.requestFailed) submitted(receipt.toBase58())
      let existing = await readReceipt(connection, receipt)
      const clearAttempt = () => {
        delete intent.requestSig
        delete intent.requestExpiry
        delete intent.requestFailed
        keep()
      }
      // Only an explicit retry may replace a definitively failed transaction.
      if (!existing && intent.requestFailed) clearAttempt()
      if (existing) submitted(receipt.toBase58())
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
            () => submitted(receipt.toBase58()),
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
        phase = "done"
        submitted(verified.receipt)
        outcome.resolve(confirmedResult(verified, { pending: true }))
      }
      // Ownership and ORAO prove the result now. The index only enriches its proof.
      // The pool count is read again first, so the proof never pairs the transfer with a stale count.
      void indexedTransfer(serial, buyer.toBase58()).then(async (indexed) => {
        await loadIndex()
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
          if (here() && shown?.v.receipt === verified.receipt) {
            shown.indexed = indexed
            reveal?.refresh()
          }
        }
      })
    } catch (error) {
      console.error(error)
      const kind = classify(error)
      const uncertain =
        !!record.store.intent?.requestSig &&
        !record.store.intent.requestFailed &&
        !(error && typeof error === "object" && "preflightFailed" in error && error.preflightFailed)
      notice = {
        tone: kind === "rejected" ? "" : "error",
        text:
          (uncertain
            ? "Your request is saved. Continue this draw to check the result."
            : kind && MESSAGES[kind]) ??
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
      outcome.resolve(null)
      busy = null
      render()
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

  function beginOpening(id: string, result: Promise<PackResult | null>) {
    const owner = session().wallet?.address
    const page = location.href
    const isCurrent = () =>
      machine.isConnected &&
      reveal === opening &&
      session().wallet?.address === owner &&
      location.href.split("#")[0] === page.split("#")[0]
    const focusDraw = () => {
      if (!isCurrent()) return
      const button = machine.querySelector<HTMLButtonElement>("button:not(:disabled)")
      if (button?.getClientRects().length) button.focus({ preventScroll: true })
    }
    reveal?.close()
    const opening = presentPackReveal(
      { id, result },
      {
        isCurrent,
        onOpeningDone: (failed) => {
          if (started && isCurrent()) render()
          if (failed)
            requestAnimationFrame(() => {
              if (document.activeElement === document.body) focusDraw()
            })
        },
        onResultClose: focusDraw,
      },
    )
    reveal = opening
    if (started) render()
  }

  function confirmedResult(
    v: DrawResult,
    indexed: Parameters<typeof resultCard>[1],
    dismiss = () => reveal?.close(),
  ): PackResult {
    const confirmed = { v, indexed }
    shown = confirmed
    return {
      tier: prizeOf(v.serial).tier,
      renderCard: () =>
        resultCard(confirmed.v, confirmed.indexed, snapshot?.counts.inEscrow ?? null, () => {
          dismiss()
          render()
          drawAction()
        }),
    }
  }

  if (beat === "sealed" || beat === "randomness" || beat === "handover" || beat === "reveal") {
    const text = {
      sealed: "Your draw is in the queue.",
      randomness: "Waiting for ORAO randomness…",
      handover: "Transferring your coin from the pool…",
      reveal: "",
    }[beat]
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
    if (beat === "reveal")
      beginOpening(
        recordedDraw.receipt,
        Promise.resolve(confirmedResult(recordedDraw, recordedDraw.indexed)),
      )
    return
  }
  async function reviewRun(sealed = false) {
    if (import.meta.env.MODE !== "design-review") return
    const { reviewDraw } = await import("../../scripts/design-review/machine")
    reviewDraw(
      sealed,
      (text) => {
        busy = text
        render()
      },
      reviewResult,
    )
  }

  async function reviewResult(opening = true) {
    if (import.meta.env.MODE !== "design-review") return
    const owner = wallet
    const { previewDraw } = await import("../../scripts/design-review/pack")
    if (owner !== wallet || !machine.isConnected) return
    const preview = previewDraw(params)
    const resume = preview.resume
    let directSheet: ReturnType<typeof openSheet> | undefined
    const result = preview.result.then((winner) => {
      if (owner !== wallet) return null
      busy = null
      if (!winner) {
        if (resume) {
          reviewContinuation = () => {
            if (busy || reveal?.playing) return
            reviewContinuation = null
            notice = null
            beginOpening(
              preview.id,
              resume().then((winner) => {
                phase = "done"
                return confirmedResult(winner, winner.indexed)
              }),
            )
          }
        }
        notice = {
          tone: "error",
          text: resume
            ? "Your request is saved. Continue this draw to check the result."
            : "The draw could not finish.",
        }
      } else {
        notice = null
        phase = "done"
        if (
          preview.legacy &&
          store &&
          key &&
          !store.draws.some((entry) => entry.receipt === winner.receipt)
        ) {
          store.draws.unshift({ ...winner, at: Date.now(), indexedSlot: winner.indexed.slot })
          localStorage.setItem(key, JSON.stringify(store))
        }
      }
      render()
      return winner
        ? confirmedResult(winner, winner.indexed, opening ? undefined : () => directSheet?.close())
        : null
    })
    if (opening) beginOpening(preview.id, result)
    else {
      const confirmed = await result
      if (confirmed && machine.isConnected && owner === wallet) {
        reviewSheet?.close()
        directSheet = reviewSheet = openSheet(
          "Your coin",
          confirmed.renderCard(),
          undefined,
          "media",
        )
      }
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
      draw: (sealed) => void reviewRun(sealed),
      open: reviewResult,
      result: () => void reviewResult(false),
    })
  }
}
