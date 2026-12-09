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
import { ensureIntent, fromHex } from "../nft.ts"
import { onSession, session, signIn, signTransaction } from "../privy.ts"
import { h, pad2, short } from "../ui.ts"
import { assetBySerial, inventory, refresh as refreshIndex } from "../v3/api.ts"
import { addressLink, countsRow, errorBox, freshnessBar, loading, txLink } from "../v3/view.ts"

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
      h("p", { className: "eyebrow" }, "EDITION V3 · FREE DRAW · SOLANA DEVNET"),
      h("h1", {}, "Draw a coin"),
      h(
        "p",
        { className: "lede" },
        "One draw transfers one of the 100 pre-minted coins out of escrow to your wallet. Randomness comes from ORAO VRF, so neither you nor Luster picks the coin. Free: you only pay Devnet fees.",
      ),
    ),
    h("a", { className: "text-link", href: "/pay" }, "Pay with a token instead ↗"),
  )
  const status = h("div"),
    stats = h("div")
  const panel = h(
    "section",
    { className: "machine", ariaLabelledby: "draw-title" },
    h("h2", { id: "draw-title" }, "Your draw"),
    h("div", { id: "machine" }, loading("Loading…")),
  )
  const steps = h("ol", { className: "steps", ariaLabel: "Draw progress" })
  const result = h("div", { ariaLive: "polite" })
  main.replaceChildren(
    intro,
    status,
    stats,
    h(
      "div",
      { className: "stage" },
      panel,
      h("aside", { className: "mine" }, h("h2", {}, "How a draw works"), steps),
    ),
    result,
  )
  const machine = panel.querySelector("#machine")!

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
    store: DrawStore | null = null,
    key: string | null = null,
    busy: string | null = null,
    notice: { text: string; tone: string; link?: Node } | null = null,
    phase = "idle",
    balance: number | null = null,
    wallet: string | null = null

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
      status.replaceChildren(freshnessBar(snapshot.index))
      stats.replaceChildren(countsRow(snapshot.counts, snapshot.index.pool))
    } catch (error) {
      status.replaceChildren(errorBox(error, loadIndex))
    }
  }

  function renderSteps() {
    const s = phase === "done" ? { requestSig: true, serial: true } : store?.intent
    const items = [
      [
        "Request",
        "Sign one transaction. It records your receipt and asks ORAO VRF for randomness.",
        s?.requestSig ? "done" : phase === "requesting" ? "active" : "",
      ],
      [
        "Randomness",
        "ORAO validators answer on chain, usually within seconds.",
        s?.serial || phase === "settling" ? "done" : phase === "waiting" ? "active" : "",
      ],
      [
        "Settle",
        "The oldest open request is settled first. You sign the hand-over; anyone may do it.",
        s?.serial ? "done" : phase === "settling" ? "active" : "",
      ],
      [
        "Verify",
        "The page checks the selection, the new owner on chain, and the index.",
        phase === "done" ? "done" : phase === "verifying" ? "active" : "",
      ],
    ]
    steps.replaceChildren(
      ...items.map(([title, text, tone], i) =>
        h(
          "li",
          { className: tone, ariaCurrent: tone === "active" ? "step" : null },
          h(
            "span",
            { className: "step-no", ariaHidden: "true" },
            tone === "done" ? "✓" : String(i + 1),
          ),
          h("div", {}, h("b", {}, title), h("p", {}, text)),
        ),
      ),
    )
  }

  function render() {
    renderSteps()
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
          "p",
          {},
          "Sign in with your email or a Solana wallet. With email, Privy creates a Solana wallet for you, which this demo uses on Devnet.",
        ),
        h(
          "button",
          { type: "button", className: "btn-primary", onclick: () => signIn().catch(() => {}) },
          "Sign in to draw",
        ),
      )
    } else if (s.authenticated && !s.wallet) box.push(loading("Creating your Solana wallet…"))
    else if (s.wallet) {
      const left = snapshot?.index?.pool ? snapshot.index.pool.availableSerials.length : null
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
            : "Draw one coin"
      if (left === 0 && !store?.intent)
        box.push(
          h(
            "button",
            { type: "button", className: "btn-primary", disabled: true },
            "All coins drawn",
          ),
        )
      else
        box.push(
          h(
            "button",
            {
              type: "button",
              className: "btn-primary" + (busy ? " loading" : ""),
              disabled: !!busy || (balance != null && balance < MIN_LAMPORTS && !store?.intent),
              onclick: run,
            },
            busy ? h("span", { className: "spinner", ariaHidden: "true" }) : "",
            busy ?? label,
          ),
        )
      if (left != null)
        box.push(h("p", { className: "fine" }, `${left} of 100 coins are in escrow right now.`))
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
          "Requesting… waiting for Devnet to confirm",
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
            ours ? "Handing your coin over…" : "Settling an earlier request in the queue first…",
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
        ownerOk: core?.owner === buyer.toBase58(),
        replayOk: replayed === serial,
      }
      renderResult(verified, null)
      // The index check reads the asset's own history, so it also works when another wallet settled this receipt.
      let indexed = await indexedTransfer(serial, buyer.toBase58())
      for (let i = 0; !indexed && i < 20; i++) {
        busy = "Waiting for the index to show the transfer…"
        render()
        await new Promise((r) => setTimeout(r, 3000))
        indexed = await indexedTransfer(serial, buyer.toBase58())
      }
      await loadIndex()
      renderResult(verified, indexed ?? { pending: true })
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
      phase = "done"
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

  function renderResult(
    v: DrawResult,
    indexed: { slot?: number; from?: string | null; to?: string | null; pending?: boolean } | null,
  ) {
    const after = snapshot?.counts
    const check = (ok: boolean | null, text: string) =>
      h(
        "li",
        { className: ok ? "ok" : ok === null ? "pending" : "bad" },
        h("span", { ariaHidden: "true" }, ok ? "✓ " : ok === null ? "… " : "✗ "),
        text,
      )
    result.replaceChildren(
      h(
        "section",
        { className: "result-card", ariaLabel: "Draw result" },
        h(
          "div",
          { className: "result-img" },
          h("img", {
            src: `/inventory/v3/images/${imageFor(v.serial)}`,
            alt: `${v.name}, illustrative photo of a fictional coin`,
            width: 320,
            height: 320,
          }),
        ),
        h(
          "div",
          {},
          h("p", { className: "eyebrow" }, `YOU DREW #${pad2(v.serial)}`),
          h("h2", { className: "h-md" }, v.name ?? `Serial ${v.serial}`),
          h(
            "p",
            {},
            `The original pre-minted asset moved from escrow to your wallet. It is the same asset that sat in the gallery, not a new mint.`,
          ),
          h(
            "ul",
            { className: "checks" },
            check(
              v.replayOk,
              `Selection replayed from ORAO output: serial ${v.replayed ?? "—"} (receipt says ${v.serial})`,
            ),
            check(v.ownerOk, `On-chain owner is your wallet ${short(v.owner)}`),
            check(
              indexed?.slot ? true : null,
              indexed?.slot
                ? `Indexed at slot ${indexed.slot.toLocaleString("en-US")}: ${short(indexed.from)} (escrow) → ${short(indexed.to)}`
                : indexed?.pending
                  ? "The index has not recorded the transfer yet"
                  : "Waiting for the index to record the transfer",
            ),
          ),
          h(
            "dl",
            { className: "facts" },
            h("div", {}, h("dt", {}, "Asset"), h("dd", {}, addressLink(v.asset, v.asset))),
            h(
              "div",
              {},
              h("dt", {}, "Receipt"),
              h("dd", {}, addressLink(v.receipt), ` · queue #${v.sequence}`),
            ),
            h(
              "div",
              {},
              h("dt", {}, "Randomness"),
              h("dd", {}, addressLink(v.randomness), " (ORAO VRF)"),
            ),
            h(
              "div",
              {},
              h("dt", {}, "Request tx"),
              h("dd", {}, v.requestSig ? txLink(v.requestSig) : "—"),
            ),
            h(
              "div",
              {},
              h("dt", {}, "Hand-over tx"),
              h("dd", {}, v.settleSig ? txLink(v.settleSig) : "settled by another wallet"),
            ),
            h(
              "div",
              {},
              h("dt", {}, "In escrow"),
              h(
                "dd",
                {},
                v.before
                  ? `${v.before.inEscrow} before → ${after?.inEscrow ?? "…"} after (index)`
                  : `${after?.inEscrow ?? "…"} now`,
              ),
            ),
          ),
          h(
            "p",
            { className: "actions" },
            h(
              "a",
              { className: "btn-secondary", href: `/coins/${pad2(v.serial)}` },
              "Open the coin page",
            ),
            " ",
            h("a", { className: "text-link", href: "/portfolio" }, "See your portfolio"),
          ),
        ),
      ),
    )
  }

  onSession(onWallet)
  await loadIndex()
  render()
}

// Same design table as src/inventory/v3.js (ten serials per design), kept local so this page stays small.
const IMAGES = [
  "owl",
  "laureate",
  "square",
  "pillars",
  "kaiyuan",
  "nymph",
  "rider",
  "ducat",
  "solidus",
  "lion",
]
const imageFor = (serial: number) => IMAGES[Math.floor((serial - 1) / 10)] + ".webp"
