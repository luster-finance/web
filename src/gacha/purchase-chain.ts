import { Buffer } from "buffer"

import { ed25519 } from "@noble/curves/ed25519"
import {
  PublicKey,
  SendTransactionError,
  Transaction,
  type Connection,
  type TransactionInstruction,
} from "@solana/web3.js"
import bs58 from "bs58"

import {
  EcvrfReadError,
  gachaProgram,
  machineTicket,
  poolAddress,
  readEcvrfDraw,
  readFixedEcvrfAdmission,
  requestEcvrfInstructions,
  verifyEcvrfDelivery,
  type FixedEcvrfDraw,
} from "../contracts/idl/sdk/gacha.mts"
import {
  decodeQuote,
  nativeMint,
  readPaidConfig,
  type SignedQuote,
} from "../contracts/idl/sdk/payments.mts"
import { savedBlockValue } from "./block-value"
import { NoAnswer, within } from "./deadline"
import type { PurchaseRead, PurchaseServices } from "./purchase"
import type { OpenPurchase, purchaseRecord, SavedPurchase } from "./purchase-record"

// The instruction encoders of @solana/web3.js use the global of Node, which browsers do not have.
globalThis.Buffer ??= Buffer

/** The Worker signs for 90 seconds. A longer quote is not one it issued. */
const LONGEST_QUOTE_SECONDS = 120
/** The longest wait between the press and the wallet once the buyer can draw. The Worker takes up to 5 seconds to quote. */
export const PREPARE_MS = 15_000
/** Do not keep an approval open past the lifetime of a normal Worker quote. */
const SIGN_MS = 90_000
/** An older blockhash may have expired during approval. Fast signatures add no read. */
const CHECK_HEIGHT_AFTER_MS = 45_000
/** The longest wait for the answer to one sending. Later, only the chain says whether it arrived. */
export const SEND_MS = 10_000

const approvalClock = () => ({ monotonic: performance.now(), wall: Date.now() })
const elapsed = (start: ReturnType<typeof approvalClock>, end = approvalClock()) =>
  Math.max(0, end.monotonic - start.monotonic, end.wall - start.wall)

type IssuedQuote = SignedQuote & { serverTime: number }
export type PurchaseChainOptions = {
  connection: Connection
  genesisHash: string
  buyer: string
  /** Lamports the page shows. The buyer never signs for another amount. */
  price: number
  record: ReturnType<typeof purchaseRecord>
  /** Whether this wallet is still the one on the page. Nothing is signed or sent for another. */
  active: () => boolean
  canSign: () => Promise<boolean>
  quote: (request: { buyer: string; requestId: string; price: number }) => Promise<IssuedQuote>
  signTransaction: (bytes: Uint8Array, buyer: string) => Promise<Uint8Array>
  isCancellation: (error: unknown) => boolean
  /** Runs one purchase at a time for this buyer across tabs. Null when another tab is running one. */
  lock: <T>(key: string, run: () => Promise<T>) => Promise<T | null>
}

const pools = {
  unconfigured: "notOpen",
  unsealed: "notOpen",
  soldOut: "soldOut",
  pending: "busy",
} as const

export async function readPool(connection: Connection) {
  const { reason } = await readFixedEcvrfAdmission(connection)
  return reason === null ? "open" : pools[reason]
}

/** Every field the buyer is about to sign for, compared with what the page shows. */
export function checkQuote(
  { quote, signature, quoteSigner, serverTime }: IssuedQuote,
  {
    buyer,
    ticket,
    price,
    signer,
  }: { buyer: PublicKey; ticket: PublicKey; price: number; signer?: PublicKey },
) {
  const signed = decodeQuote(quote)
  // The server's clock on both sides: a wrong device clock neither refuses a good quote nor accepts a long one.
  const left = Number(signed.expiresAt) - serverTime
  if (
    !signed.program.equals(gachaProgram) ||
    !signed.buyer.equals(buyer) ||
    !signed.treasury.equals(ticket) ||
    !signed.mint.equals(nativeMint) ||
    signed.amount !== BigInt(price) ||
    !(left > 0 && left <= LONGEST_QUOTE_SECONDS) ||
    !signer?.equals(quoteSigner) ||
    !ed25519.verify(signature, quote, quoteSigner.toBytes(), { zip215: false })
  )
    throw new Error("The quote differs from the purchase on the page")
  return left * 1_000
}

function resultOf(draw: FixedEcvrfDraw & { status: "settled" }, at: number): SavedPurchase {
  const { admission, candidates, settlement } = draw.ecvrf
  // Also refuses a settlement in the slot of the purchase, where the result could have been chosen.
  const winner = verifyEcvrfDelivery(admission, settlement, candidates)
  return {
    serial: winner.position,
    poolBefore: candidates.length,
    buyer: draw.buyer,
    ticket: draw.id,
    blockValue: savedBlockValue(settlement),
    slot: draw.requestSlot,
    at,
    signature: settlement.signature,
  }
}

/** The purchase of one buyer from the fixed pool, against the chain. */
export function purchaseChain({
  connection,
  genesisHash,
  buyer: address,
  price,
  record,
  active,
  canSign,
  quote,
  signTransaction,
  isCancellation,
  lock,
}: PurchaseChainOptions): Pick<
  PurchaseServices<SavedPurchase>,
  "readPool" | "buy" | "readPurchase"
> {
  const buyer = new PublicKey(address)
  // Outlives the saved record: another tab may have ended the same purchase already.
  let current = record.read().open

  async function prepare(signal: AbortSignal, canStart: () => boolean) {
    if ((await connection.getGenesisHash()) !== genesisHash)
      throw new Error("The RPC is on another network")
    // Every quote counts against the buyer's limit, so a purchase that was given up asks for none.
    if (!(await canSign()) || !active()) return null
    signal.throwIfAborted()
    const requestId = crypto.getRandomValues(new Uint8Array(16))
    const ticket = machineTicket(poolAddress, buyer, requestId)
    const hex = Buffer.from(requestId).toString("hex")
    if (!canStart()) return null
    // The window includes the round trip to request a quote, starting after wallet connection.
    const quotedAt = approvalClock()
    const [paid, config, { blockhash, lastValidBlockHeight }] = await Promise.all([
      quote({ buyer: address, requestId: hex, price }),
      readPaidConfig(connection),
      connection.getLatestBlockhash("confirmed"),
    ])
    const quoteMs = checkQuote(paid, { buyer, ticket, price, signer: config?.quoteSigner })
    const instructions: TransactionInstruction[] = await requestEcvrfInstructions(
      connection,
      poolAddress,
      buyer,
      requestId,
      paid,
    )
    const transaction = new Transaction({ feePayer: buyer, blockhash, lastValidBlockHeight }).add(
      ...instructions,
    )
    return {
      requestId: hex,
      ticket: ticket.toBase58(),
      transaction,
      lastValidBlockHeight,
      quotedAt,
      quoteMs: Math.min(SIGN_MS, quoteMs),
    }
  }

  const buy: PurchaseServices<SavedPurchase>["buy"] = async ({
    walletOpens,
    signed,
    canStart,
    submitted,
  }) => {
    const follow = (saved: OpenPurchase) => {
      current = saved
      signed(saved.signature)
      return "sent" as const
    }
    const outcome = await lock(record.key, async () => {
      const saved = record.read().open
      if (saved) return follow(saved)
      try {
        // A purchase that could not be saved must not cost the buyer a quote and a signature first.
        await record.ready()
      } catch (error) {
        console.warn("The purchase could not be saved", error)
        return "unprepared"
      }
      let prepared: Awaited<ReturnType<typeof prepare>>
      const preparation = new AbortController()
      try {
        prepared = await within(PREPARE_MS, prepare(preparation.signal, canStart))
      } catch (error) {
        preparation.abort()
        console.warn("The purchase could not be prepared", error)
        return "unprepared"
      }
      if (!prepared) return canStart() ? "walletUnavailable" : "abandoned"
      if (!canStart()) return "abandoned"
      if (!active()) return "unprepared"
      const { transaction, quotedAt, quoteMs, ...purchase } = prepared
      let bytes: Uint8Array
      let approved: Transaction
      let approvedAt: ReturnType<typeof approvalClock>
      const walletAt = approvalClock()
      const signMs = quoteMs - elapsed(quotedAt, walletAt)
      if (signMs <= 0) return "unprepared"
      walletOpens()
      try {
        bytes = await within(
          signMs,
          signTransaction(
            transaction.serialize({ requireAllSignatures: false, verifySignatures: false }),
            address,
          ),
        )
        approvedAt = approvalClock()
        if (elapsed(quotedAt, approvedAt) >= quoteMs) return "signatureTimeout"
        approved = Transaction.from(bytes)
      } catch (error) {
        if (error instanceof NoAnswer) return "signatureTimeout"
        return isCancellation(error) ? "cancelled" : "unprepared"
      }
      if (
        !approved.signature ||
        !approved.serializeMessage().equals(transaction.serializeMessage()) ||
        !approved.verifySignatures()
      ) {
        reportError(new Error("The wallet returned another transaction than the one shown"))
        return "unprepared"
      }
      if (!active()) return "unprepared"
      const height =
        elapsed(walletAt, approvedAt) >= CHECK_HEIGHT_AFTER_MS
          ? await within(SEND_MS, connection.getBlockHeight("confirmed")).catch(() => undefined)
          : undefined
      if (!active()) return "unprepared"
      if (!(await canSign().catch(() => false)) || !active()) return "walletUnavailable"
      if (height !== undefined && height > purchase.lastValidBlockHeight) return "signatureExpired"
      const open: OpenPurchase = {
        ...purchase,
        paid: price,
        signature: bs58.encode(approved.signature),
      }
      const onTime = () => elapsed(quotedAt) < quoteMs
      try {
        // Saving can wait for another tab, so the last checks before the send run right before the write.
        if (!(await record.open(open, () => onTime() && active())))
          return onTime() ? "unprepared" : "signatureExpired"
      } catch {
        // Unsaved, a reload could not find it again and might charge the buyer twice.
        return "unprepared"
      }
      current = open
      signed(open.signature)
      try {
        const sending = connection.sendRawTransaction(bytes, { preflightCommitment: "confirmed" })
        submitted({
          ticket: open.ticket,
          signature: open.signature,
          accepted: sending.then(
            (signature) => signature === open.signature,
            () => false,
          ),
        })
        await within(SEND_MS, sending)
      } catch (error) {
        if (!refusedBeforeSending(error)) throw error
        await end(open.ticket)
        return "refused"
      }
      return "sent"
    })
    if (outcome !== null) return outcome
    // A tab may still hold its lock while it waits for the send to come back.
    const saved = active() ? record.read().open : undefined
    return saved ? follow(saved) : "unprepared"
  }

  async function end(ticket: string, ending?: Parameters<typeof record.close>[1]) {
    try {
      await record.close(ticket, ending)
    } catch (error) {
      // The purchase is over either way. An old open record is read again on the next visit.
      reportError(error)
    }
    if (current?.ticket === ticket) current = undefined
  }

  /** Without a ticket on the chain, only a final failure or the expiry of the signature says it will never come. */
  async function withoutTicket({
    ticket,
    signature,
    lastValidBlockHeight,
  }: OpenPurchase): Promise<PurchaseRead<SavedPurchase>> {
    const readStatus = () =>
      connection.getSignatureStatuses([signature], { searchTransactionHistory: true })
    let {
      value: [status],
    } = await readStatus()
    let slot: number
    if (!status) {
      const { blockHeight, absoluteSlot } = await connection.getEpochInfo("finalized")
      if (blockHeight === undefined || blockHeight <= lastValidBlockHeight)
        return { stage: "sent", signature }
      // A signature absent before the height read may have arrived by that finalized height.
      const later = await readStatus()
      if (later.context.slot < absoluteSlot) return { stage: "sent", signature }
      status = later.value[0]
      slot = absoluteSlot
    } else {
      slot = status.slot
    }
    if (status && (status.confirmationStatus !== "finalized" || status.err === null))
      return { stage: "sent", signature }
    const account = await connection.getAccountInfo(new PublicKey(ticket), {
      commitment: "finalized",
      minContextSlot: slot,
    })
    if (account) return { stage: "sent", signature }
    const close = (still: () => boolean) => end(ticket, { still })
    return status ? { refused: true, close } : { notReceived: true, close }
  }

  async function readPurchase(): Promise<PurchaseRead<SavedPurchase>> {
    if (!current) throw new Error("There is no open purchase to read")
    const open = current
    const delivery = (delivered: SavedPurchase) => ({
      delivered,
      async close() {
        try {
          await record.deliver(open.ticket, delivered)
        } catch (error) {
          reportError(error)
        }
      },
      async seen(discardOnFailure = false) {
        try {
          await record.deliver(open.ticket, delivered, true)
        } catch (error) {
          reportError(error)
          if (!discardOnFailure) return false
          try {
            await record.close(open.ticket)
          } catch (error) {
            reportError(error)
            return false
          }
        }
        if (current?.ticket === open.ticket) current = undefined
        return true
      },
    })
    const saved = record
      .read()
      .results.find((result) => result.ticket === open.ticket && result.buyer === address)
    if (saved) return delivery(saved)
    let snapshot: Awaited<ReturnType<typeof readEcvrfDraw>>
    try {
      snapshot = await readEcvrfDraw(connection, {
        ticket: new PublicKey(open.ticket),
        purchaseSignature: open.signature,
      })
    } catch (error) {
      if (error instanceof EcvrfReadError && error.code === "ticketNotFound")
        return withoutTicket(open)
      throw error
    }
    const { data, finalized } = snapshot
    const paid = Number(data.payment.amount)
    if (
      data.buyer !== address ||
      data.requestId !== open.requestId ||
      data.payment.mint !== nativeMint.toBase58() ||
      paid !== open.paid
    )
      throw new Error("The ticket differs from the purchase that was signed")
    if (data.status === "pending") {
      const expired = BigInt(finalized.slot) >= BigInt(data.deadlineSlot)
      return { stage: expired ? "refunding" : "drawing", paid, signature: open.signature }
    }
    if (data.status === "refunded") {
      const { claim } = data
      // The refund is only decided. The price is back once the claim has paid it out.
      if (!claim) return { stage: "refunding", paid, signature: open.signature }
      if (!claim.refunded || claim.recipient !== address)
        throw new Error("The refund went to another wallet")
      const refunded = { paid: Number(claim.payment.amount), signature: claim.signature }
      const saved = { ...refunded, ticket: open.ticket, at: Date.now() }
      return { refunded, close: (still) => end(open.ticket, { refunded: saved, still }) }
    }
    let delivered: SavedPurchase
    try {
      delivered = resultOf(data, Date.now())
    } catch (error) {
      reportError(error)
      throw error
    }
    return delivery(delivered)
  }

  return {
    readPool: () => readPool(connection),
    buy,
    readPurchase,
  }
}

/**
 * A preflight simulation error means this RPC did not forward the fresh, sign-only transaction. This
 * is its only submission, under the buyer lock. web3.js also wraps other RPC errors in this class.
 */
const refusedBeforeSending = (error: unknown) =>
  error instanceof SendTransactionError &&
  /^transaction simulation failed\b/i.test(error.transactionError.message) &&
  !/already been processed/i.test(error.transactionError.message)
