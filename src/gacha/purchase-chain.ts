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
  encodeTimedRequestId,
  gachaProgram,
  machineTicket,
  poolAddress,
  readFixedEcvrfAdmission,
  requestEcvrfInstructions,
  verifyEcvrfDelivery,
  type EcvrfAdmission,
  type EcvrfDelivery,
  type FixedEcvrfDraw,
} from "../contracts/idl/sdk/gacha.mts"
import {
  decodeQuote,
  nativeMint,
  readPaidConfig,
  type SignedQuote,
} from "../contracts/idl/sdk/payments.mts"
import { savedBlockValue } from "./block-value"
import { within } from "./deadline"
import { DrawQuoteRejected } from "./draw-quote"
import type { PurchaseRead, PurchaseServices } from "./purchase"
import { readDraw, type ReadPublished } from "./purchase-evidence"
import type { OpenPurchase, purchaseRecord, SavedPurchase } from "./purchase-record"

// The instruction encoders of @solana/web3.js use the global of Node, which browsers do not have.
globalThis.Buffer ??= Buffer

/** The Worker signs for 90 seconds. A longer quote is not one it issued. */
const LONGEST_QUOTE_SECONDS = 120
/** The longest wait between the press and the wallet once the buyer can draw. The Worker takes up to 5 seconds to quote. */
export const PREPARE_MS = 15_000
/** The longest wait for the answer to one sending. Later, only the chain says whether it arrived. */
export const SEND_MS = 10_000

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
  readPublished: ReadPublished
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
}

function savedResult(
  admission: EcvrfAdmission,
  settlement: EcvrfDelivery,
  poolBefore: number,
): SavedPurchase {
  return {
    serial: settlement.position,
    poolBefore,
    buyer: admission.buyer,
    ticket: admission.ticket,
    blockValue: savedBlockValue(settlement),
    slot: Number(admission.acceptedSlot),
    at: Date.now(),
    signature: settlement.signature,
    purchaseSignature: admission.signature,
  }
}

function resultOf(draw: FixedEcvrfDraw & { status: "settled" }): SavedPurchase {
  const { admission, candidates, settlement } = draw.ecvrf
  // Also refuses a settlement in the slot of the purchase, where the result could have been chosen.
  verifyEcvrfDelivery(admission, settlement, candidates)
  return savedResult(admission, settlement, candidates.length)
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
  readPublished,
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

  async function prepare(signal: AbortSignal) {
    if ((await connection.getGenesisHash()) !== genesisHash)
      throw new Error("The RPC is on another network")
    // Every quote counts against the buyer's limit, so a purchase that was given up asks for none.
    if (!(await canSign()) || !active()) return null
    signal.throwIfAborted()
    const random = crypto.getRandomValues(new Uint8Array(8))
    const [paid, config, { blockhash, lastValidBlockHeight }] = await Promise.all([
      quote({ buyer: address, requestId: Buffer.from(random).toString("hex"), price }),
      readPaidConfig(connection),
      connection.getLatestBlockhash("confirmed"),
    ])
    const requestId = encodeTimedRequestId(decodeQuote(paid.quote).expiresAt, random)
    const ticket = machineTicket(poolAddress, buyer, requestId)
    checkQuote(paid, { buyer, ticket, price, signer: config?.quoteSigner })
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
      requestId: requestId.toString("hex"),
      ticket: ticket.toBase58(),
      transaction,
      lastValidBlockHeight,
    }
  }

  const buy: PurchaseServices<SavedPurchase>["buy"] = async ({ walletOpens, signed }) => {
    const outcome = await lock(record.key, async () => {
      const saved = record.read().open
      if (saved) {
        // Another tab started this purchase. Follow it instead of asking for a second signature.
        current = saved
        signed(saved.signature)
        return "sent"
      }
      let prepared: Awaited<ReturnType<typeof prepare>>
      const preparation = new AbortController()
      try {
        prepared = await within(PREPARE_MS, prepare(preparation.signal))
      } catch (error) {
        preparation.abort()
        if (error instanceof DrawQuoteRejected)
          return error.reason === "LegacyRequestId" ? "reload" : "paused"
        console.warn("The purchase could not be prepared", error)
        return "unprepared"
      }
      if (!prepared) return "walletUnavailable"
      if (!active()) return "unprepared"
      const { transaction, ...purchase } = prepared
      let bytes: Uint8Array
      let approved: Transaction
      walletOpens()
      try {
        bytes = await signTransaction(
          transaction.serialize({ requireAllSignatures: false, verifySignatures: false }),
          address,
        )
        approved = Transaction.from(bytes)
      } catch (error) {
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
      if (!(await canSign().catch(() => false)) || !active()) return "walletUnavailable"
      const open: OpenPurchase = {
        ...purchase,
        paid: price,
        signature: bs58.encode(approved.signature),
      }
      try {
        record.open(open)
      } catch {
        // Unsaved, a reload could not find it again and might charge the buyer twice.
        return "unprepared"
      }
      current = open
      signed(open.signature)
      try {
        await within(
          SEND_MS,
          connection.sendRawTransaction(bytes, { preflightCommitment: "confirmed" }),
        )
      } catch (error) {
        if (!refusedBeforeSending(error)) throw error
        end(open.ticket)
        return "refused"
      }
      return "sent"
    })
    return outcome ?? "unprepared"
  }

  function end(ticket: string, ending?: Parameters<typeof record.close>[1]) {
    try {
      record.close(ticket, ending)
    } catch (error) {
      // The purchase is over either way. An old open record is read again on the next visit.
      reportError(error)
    }
    if (current?.ticket === ticket) current = undefined
  }

  function confirm(open: OpenPurchase) {
    if (open.confirmed === true) return
    open.confirmed = true
    try {
      record.confirm(open.signature)
    } catch (error) {
      reportError(error)
    }
  }

  async function readPurchase(): Promise<PurchaseRead<SavedPurchase>> {
    if (!current) throw new Error("There is no open purchase to read")
    const open = current
    const refund = (paid: number, signature: string) => {
      const refunded = { paid, signature }
      const saved = {
        ...refunded,
        ticket: open.ticket,
        at: Date.now(),
        purchaseSignature: open.signature,
      }
      return { refunded, close: () => end(open.ticket, { refunded: saved }) }
    }
    const saved = record.read()
    if (
      (saved.open?.signature === open.signature && saved.open.confirmed === true) ||
      saved.results.some((result) => result?.purchaseSignature === open.signature) ||
      saved.refunds.some((result) => result?.purchaseSignature === open.signature)
    )
      open.confirmed = true
    const read = await readDraw(connection, open, address, readPublished)
    if (read.kind === "unavailable") {
      confirm(open)
      return { stage: "resultUnavailable", signature: open.signature, unread: true }
    }
    if (read.kind === "published") {
      confirm(open)
      const delivered = savedResult(read.admission, read.settlement, read.candidates.length)
      return { delivered, close: () => end(open.ticket, { delivered }) }
    }
    if (read.kind === "publishedRefund") {
      confirm(open)
      return refund(read.paid, read.signature)
    }
    if (read.kind === "sent" || read.kind === "incomplete")
      return { stage: "sent", signature: open.signature, unread: read.kind === "incomplete" }
    if (read.kind === "refused" || read.kind === "notReceived") {
      const close = () => end(open.ticket)
      return read.kind === "refused" ? { refused: true, close } : { notReceived: true, close }
    }
    const { data, finalized } = read.snapshot
    const paid = Number(data.payment.amount)
    if (
      data.buyer !== address ||
      data.requestId !== open.requestId ||
      data.payment.mint !== nativeMint.toBase58() ||
      paid !== open.paid
    )
      throw new Error("The ticket differs from the purchase that was signed")
    confirm(open)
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
      return refund(Number(claim.payment.amount), claim.signature)
    }
    let delivered: SavedPurchase
    try {
      delivered = resultOf(data)
    } catch (error) {
      reportError(error)
      throw error
    }
    return { delivered, close: () => end(open.ticket, { delivered }) }
  }

  return {
    readPool: () => readPool(connection),
    buy,
    readPurchase,
  }
}

/**
 * The RPC runs the purchase before it forwards it, so its own error means nothing was sent. The one exception is a
 * purchase that already landed, which it also reports as an error. A lost connection says neither.
 */
const refusedBeforeSending = (error: unknown) =>
  error instanceof SendTransactionError &&
  /^Transaction simulation failed(?::|$)/i.test(error.transactionError.message) &&
  !/already been processed/i.test(error.transactionError.message)
