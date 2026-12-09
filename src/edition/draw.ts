import type { TransactionInstruction, PublicKey } from "@solana/web3.js"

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
  serial?: number
  settleSigs?: { sig: string; receipt: string; serial: number; ours: boolean }[]
  verified?: DrawResult
}
type DrawStore = {
  intent?: DrawIntent
  draws: (DrawResult & { indexedSlot: number; at: number })[]
}
// Edition V3 draw: one of the 100 pre-minted coins leaves escrow for your wallet.
//   1. request  — you sign one transaction; the program records a receipt and asks ORAO VRF for randomness.
//   2. settle   — once ORAO has answered, anyone may settle the oldest open request (FIFO). The page settles
//                 the queue head with your signature until your own receipt has a serial.
//   3. verify   — the page re-derives the serial from ORAO's output, checks the asset's on-chain owner,
//                 and waits for the index to show the transfer, so the gallery and portfolio agree.
import { Buffer } from "buffer"

import { decodeAsset } from "../../worker/v3/decode.ts"
import { clusters } from "../catalog.ts"
import { poolOdds, type PoolOdds } from "../gacha/prizes.ts"
import { recordedDraw } from "../gacha/recorded-draw.ts"
import { asset } from "../inventory/v3.ts"
import { ensureIntent, fromHex } from "../nft.ts"
import { onSession, session, signIn, signTransaction } from "../privy.ts"
import { h, loads } from "../ui.ts"
import {
  assetBySerial,
  events,
  inventory,
  refresh as refreshIndex,
  syncIfStale,
} from "../v3/api.ts"
import { addressLink, errorBox, freshnessBar, loading, txLink } from "../v3/view.ts"
import {
  dropRates,
  fairness,
  prizePool,
  recentDraws,
  resultCard,
  stage,
  summary,
  type Beat,
} from "./machine.ts"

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
  rejected:
    "You cancelled the signature. Nothing was sent. Press the button again to retry the same draw.",
  noFunds:
    "Your wallet needs a little Devnet SOL for fees and the randomness request (about 0.01 SOL).",
  alreadyRequested: "This draw was already requested. The page is following it.",
  soldOut: "All 100 coins have been drawn. Nothing was charged beyond the network fee.",
  expired:
    "The transaction expired before it landed. Press the button again to retry the same draw.",
}

export default async function draw(main: HTMLElement) {
  const intro = h(
    "section",
    { className: "intro" },
    h(
      "div",
      {},
      h("p", { className: "eyebrow" }, "EDITION V3 · SOLANA DEVNET"),
      h("h1", {}, "Draw a coin"),
      h(
        "p",
        { className: "lede" },
        "100 coins were minted in advance and sit in an on-chain prize pool. Each draw moves one of them to your wallet, chosen by verifiable randomness.",
      ),
    ),
  )
  const status = h("div")
  const result = h("div", { ariaLive: "polite" })
  const summaryBox = h("div", {}, summary(null, null)),
    ratesBox = h("div", {}, dropRates(null, null)),
    stageBox = h("div"),
    machine = h("div", { id: "machine" }, loading("Loading…"))
  const panel = h(
    "aside",
    { className: "machine-panel", ariaLabel: "Draw" },
    summaryBox,
    stageBox,
    machine,
    ratesBox,
    h(
      "div",
      { className: "panel-foot" },
      h("a", { className: "btn-secondary", href: "/pay" }, "Pay ¥500 with tokens"),
      h("a", { className: "text-link", href: "#fairness" }, "How a draw is decided"),
    ),
  )
  const poolBox = h("div", { className: "pool" }, loading("Reading the prize pool…"))
  const recentBox = h("div", {}, recentDraws(null))
  main.replaceChildren(
    intro,
    status,
    result,
    h(
      "div",
      { className: "gacha" },
      h(
        "div",
        { className: "gacha-main" },
        h(
          "section",
          { id: "pool", ariaLabelledby: "pool-title" },
          h(
            "div",
            { className: "section-head" },
            h("h2", { id: "pool-title" }, "Prize pool"),
            h("p", {}, "Ten designs, ten coins each. Values are demo values in yen."),
          ),
          poolBox,
        ),
        h(
          "section",
          { ariaLabelledby: "recent-title" },
          h(
            "div",
            { className: "section-head" },
            h("h2", { id: "recent-title" }, "Recent draws"),
            h("a", { className: "text-link", href: "/activity" }, "All activity →"),
          ),
          recentBox,
        ),
      ),
      panel,
    ),
  )

  const [{ Connection, PublicKey, Transaction, SendTransactionError }, v3, bs58] =
    await Promise.all([
      import("@solana/web3.js"),
      import("../contracts/inventory-draw.ts"),
      import("bs58").then((m) => m.default),
    ])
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

  let snapshot: Inventory | null = null,
    odds: PoolOdds | null = null,
    store: DrawStore | null = null,
    key: string | null = null,
    busy: string | null = null,
    notice: { text: string; tone: string; link?: Node } | null = null,
    phase = "idle",
    balance: number | null = null,
    wallet: string | null = null,
    drawn: number | null = null,
    stageKey = "",
    started = false
  const recentLoad = loads()

  const recall = (storageKey: string): DrawStore | null => {
    try {
      return JSON.parse(localStorage.getItem(storageKey) ?? "null")
    } catch {
      return null
    }
  }

  async function loadIndex() {
    try {
      snapshot = await inventory({ limit: 1 })
      syncIfStale(snapshot.index, () => void loadIndex())
      status.replaceChildren(freshnessBar(snapshot.index))
      const pool = snapshot.index.pool
      odds = pool ? poolOdds(pool.availableSerials) : null
      summaryBox.replaceChildren(summary(odds, pool?.pending ?? null))
      ratesBox.replaceChildren(dropRates(odds, pool?.pending ?? null))
      poolBox.replaceChildren(
        ...(odds
          ? prizePool(odds)
          : [h("p", { className: "muted" }, "The index has not read the prize pool yet.")]),
      )
    } catch (error) {
      status.replaceChildren(errorBox(error, () => void loadIndex()))
    }
    void loadRecent()
    // Coins may have left the pool since the controls were drawn (sold out, queue length).
    if (started) render()
  }

  // Recent draws load on their own: a slow history read never holds back the pool, sign-in or a draw. Events of
  // every kind share the pages, so this reads on until it has eight settlements or the history ends.
  async function loadRecent() {
    const current = recentLoad()
    try {
      const draws = []
      for (let page = 1, pages = 1; page <= Math.min(pages, 6) && draws.length < 8; page++) {
        const batch = await events({ page, limit: 50 })
        pages = batch.pages
        for (const e of batch.items)
          if (e.kind === "settle" && e.ok && e.serials.length === 1)
            draws.push({ signature: e.signature, serial: e.serials[0], blockTime: e.blockTime })
      }
      if (current()) recentBox.replaceChildren(recentDraws(draws.slice(0, 8)))
    } catch {
      if (current())
        recentBox.replaceChildren(
          h("p", { className: "muted" }, "Recent draws could not be read from the index."),
        )
    }
  }

  // The stage is rebuilt only when its beat changes, so re-rendering the controls never restarts its motion.
  function showStage(beat: Beat | null, text = "", serial?: number | null) {
    const next = beat ? `${beat}:${serial ?? ""}` : ""
    if (next !== stageKey) {
      stageKey = next
      stageBox.replaceChildren(...(beat ? [stage(beat, text, serial)] : []))
    } else if (beat) stageBox.querySelector(".reveal-text")!.textContent = text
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
    else if (intent?.requestSig)
      showStage("sealed", "Your draw is in the queue. Press Continue to follow it.")
    else showStage(null)
  }

  function render() {
    renderStage()
    const s = session()
    const box = []
    if (!s.ready) box.push(loading("Loading sign-in…"))
    else if (s.error && !s.authenticated)
      box.push(
        h(
          "div",
          { className: "notice error", role: "alert" },
          h("p", {}, "Sign-in failed: " + s.error),
        ),
      )
    if (s.ready && !s.authenticated) {
      box.push(
        h(
          "button",
          {
            type: "button",
            className: "btn-primary btn-draw",
            onclick: () => signIn().catch(() => {}),
          },
          "Sign in to draw",
        ),
        h(
          "p",
          { className: "fine" },
          "Sign in with your email or a Solana wallet. With email, Privy creates a Devnet wallet for you.",
        ),
      )
    } else if (s.authenticated && !s.wallet) box.push(loading("Creating your Solana wallet…"))
    else if (s.wallet) {
      const left = odds?.left ?? null
      if (balance != null && balance < MIN_LAMPORTS && !store?.intent)
        box.push(
          h(
            "div",
            { className: "notice warn" },
            h("p", {}, MESSAGES.noFunds, " "),
            h(
              "a",
              { className: "ext", href: FAUCET, target: "_blank", rel: "noopener noreferrer" },
              "Get Devnet SOL ↗",
            ),
            h("p", { className: "fine" }, "Your address: ", h("code", {}, s.wallet.address)),
          ),
        )
      const label = store?.intent?.verified
        ? "Check the index again"
        : store?.intent?.requestSig
          ? "Continue this draw"
          : store?.intent
            ? "Retry the same draw"
            : phase === "done"
              ? "Draw again"
              : "Draw one coin"
      if (left === 0 && !store?.intent)
        box.push(
          h(
            "button",
            { type: "button", className: "btn-primary btn-draw", disabled: true },
            "All coins drawn",
          ),
        )
      else
        box.push(
          h(
            "button",
            {
              type: "button",
              className: "btn-primary btn-draw" + (busy ? " loading" : ""),
              disabled: !!busy || (balance != null && balance < MIN_LAMPORTS && !store?.intent),
              onclick: run,
            },
            busy ? h("span", { className: "spinner", ariaHidden: "true" }) : "",
            busy ?? label,
          ),
        )
      box.push(
        h(
          "p",
          { className: "wallet-line" },
          h("span", { className: "label-md" }, "WALLET"),
          " ",
          addressLink(s.wallet.address),
          " · ",
          s.wallet.label,
          balance != null ? ` · ${(balance / 1e9).toFixed(4)} SOL` : "",
        ),
      )
    }
    if (notice)
      box.push(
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
      box.push(
        h("p", { className: "fine" }, "Request transaction: ", txLink(store.intent.requestSig)),
      )
    machine.replaceChildren(...box)
  }

  async function onWallet(s: Session) {
    const address = s.wallet?.address ?? null
    if (address === wallet) return render()
    wallet = address
    // A finished reveal belongs to the wallet that drew it.
    drawn = null
    result.replaceChildren()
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
    key = ["luster-v3", poolAddress.toBase58(), address].join(":")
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
      if ((await connection.getGenesisHash()) !== config.genesisHash)
        throw new Error("The RPC is not Solana Devnet.")
      const intent: DrawIntent = ensureIntent(record.store, (bytes) =>
        crypto.getRandomValues(bytes),
      )
      if (!keep())
        throw new Error(
          "This browser could not save the draw’s request ID, so a reload could not resume it. Check private browsing or storage settings.",
        )
      const requestId = fromHex(intent.requestId)
      const receipt = receiptAddress(buyer, requestId)
      intent.receipt = receipt.toBase58()

      // 1. Request (skipped when the receipt already exists: a retry never requests twice).
      let existing = await readReceipt(connection, receipt)
      if (!existing) {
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
          text: `${verified.name} is yours on chain. The index has not recorded the transfer yet; press “Check the index again” in a moment.`,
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
              text: `${verified.name} is yours. The selection, the new owner and the index are verified.`,
            }
          : { tone: "error", text: "The draw settled but a check failed. See the details below." }
    } catch (error) {
      console.error(error)
      const kind = classify(error)
      notice = {
        tone: kind === "rejected" ? "" : "error",
        text:
          (kind && MESSAGES[kind]) ??
          "The draw could not finish: " +
            (error instanceof Error ? error.message : String(error)) +
            ". Press the button again to resume the same draw.",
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

  function renderResult(v: DrawResult, indexed: Parameters<typeof resultCard>[1]) {
    result.replaceChildren(resultCard(v, indexed, snapshot?.counts.inEscrow ?? null))
  }

  await loadIndex()
  main.append(
    fairness({
      program: v3.inventoryProgram.toBase58(),
      pool: poolAddress.toBase58(),
      collection: v3.collectionAddress.toBase58(),
    }),
  )
  // Development only: `/draw?preview=<beat>` shows one beat of the reveal from a recorded Devnet draw, so the
  // stage and the result can be reviewed without a wallet. It never sends anything.
  const beat = import.meta.env.DEV ? new URLSearchParams(location.search).get("preview") : null
  if (beat === "sealed" || beat === "randomness" || beat === "handover" || beat === "reveal") {
    const text = {
      sealed: "Your draw is in the queue. Position 1.",
      randomness: "Waiting for ORAO randomness…",
      handover: "Transferring your coin from the pool…",
      reveal: `You drew ${recordedDraw.name}.`,
    }[beat]
    showStage(beat, text, recordedDraw.serial)
    machine.replaceChildren(
      h(
        "button",
        { type: "button", className: "btn-primary btn-draw", disabled: beat !== "reveal" },
        beat === "reveal" ? "" : h("span", { className: "spinner", ariaHidden: "true" }),
        beat === "reveal" ? "Draw again" : text,
      ),
      h(
        "p",
        { className: "notice", role: "status" },
        "Preview of a recorded Devnet draw. Nothing is sent.",
      ),
    )
    if (beat === "reveal") renderResult(recordedDraw, recordedDraw.indexed)
    return
  }
  started = true
  onSession(onWallet)
  render()
}
