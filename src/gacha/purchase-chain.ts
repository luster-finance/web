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
import { within } from "./deadline"
import { PREPARE_MS, type PurchaseRead, type PurchaseServices } from "./purchase"
import type { OpenPurchase, purchaseRecord, SavedPurchase } from "./purchase-record"
import {
  beforeSigning,
  PREPARATION_RETRY_MS,
  RpcRateLimit,
  type PurchaseRpcRead,
} from "./purchase-rpc"

// The instruction encoders of @solana/web3.js use the global of Node, which browsers do not have.
globalThis.Buffer ??= Buffer

/** The Worker signs for 90 seconds. A longer quote is not one it issued. */
const LONGEST_QUOTE_SECONDS = 120
/** The longest wait for the answer to one sending. Later, only the chain says whether it arrived. */
export const SEND_MS = 10_000

type IssuedQuote = SignedQuote & { serverTime: number }
export type PurchaseChainOptions = {
  connection: Connection
  readConnection: (scope: PurchaseRpcRead) => Connection
  genesisHash: string
  buyer: string
  /** Lamports the page shows. The buyer never signs for another amount. */
  price: number
  record: ReturnType<typeof purchaseRecord>
  /** Whether this wallet is still the one on the page. Nothing is signed or sent for another. */
  active: () => boolean
  canSign: () => Promise<boolean>
  signal: AbortSignal
  quote: (request: {
    buyer: string
    requestId: string
    price: number
    signal: AbortSignal
  }) => Promise<IssuedQuote>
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
  readConnection,
  genesisHash,
  buyer: address,
  price,
  record,
  active,
  canSign,
  signal,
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

  function prepare(deadline: number) {
    const ms = Math.min(PREPARE_MS, deadline - performance.now())
    return beforeSigning(
      ms,
      signal,
      async ({ signal, check, read }) => {
        const rpc = readConnection({ signal, read })
        if ((await rpc.getGenesisHash()) !== genesisHash)
          throw new Error("The RPC is on another network")
        const config = await readPaidConfig(rpc)
        if (!config) throw new Error("There is no payment configuration")
        const requestId = crypto.getRandomValues(new Uint8Array(16))
        const ticket = machineTicket(poolAddress, buyer, requestId)
        const hex = Buffer.from(requestId).toString("hex")
        // Get the freshest blockhash after any waits for the other reads, just before the quote.
        const { blockhash, lastValidBlockHeight } = await rpc.getLatestBlockhash("confirmed")
        check()
        if (!(await canSign()) || !active()) return null
        check()
        const paid = await quote({ buyer: address, requestId: hex, price, signal })
        check()
        checkQuote(paid, { buyer, ticket, price, signer: config.quoteSigner })
        const instructions: TransactionInstruction[] = await requestEcvrfInstructions(
          connection,
          poolAddress,
          buyer,
          requestId,
          paid,
        )
        const transaction = new Transaction({
          feePayer: buyer,
          blockhash,
          lastValidBlockHeight,
        }).add(...instructions)
        return {
          requestId: hex,
          ticket: ticket.toBase58(),
          transaction,
          lastValidBlockHeight,
          check,
        }
      },
      PREPARATION_RETRY_MS,
    )
  }

  const buy: PurchaseServices<SavedPurchase>["buy"] = async ({ deadline, walletOpens, signed }) => {
    const outcome = await lock(record.key, async () => {
      const saved = record.read().open
      if (saved) {
        // Another tab started this purchase. Follow it instead of asking for a second signature.
        current = saved
        signed(saved.signature)
        return "sent"
      }
      let prepared: Awaited<ReturnType<typeof prepare>>
      try {
        prepared = await prepare(deadline)
      } catch (error) {
        if (error instanceof RpcRateLimit) return "limited"
        if (signal.aborted) return "unprepared"
        console.warn("The purchase could not be prepared", error)
        return "unprepared"
      }
      if (!prepared) return "walletUnavailable"
      if (!active()) return "unprepared"
      const { transaction, check, ...purchase } = prepared
      let bytes: Uint8Array
      let approved: Transaction
      try {
        const unsigned = transaction.serialize({
          requireAllSignatures: false,
          verifySignatures: false,
        })
        check()
        walletOpens()
        if (!active()) return "unprepared"
        check()
        bytes = await signTransaction(unsigned, address)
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

  /** Without a ticket on the chain, only a final failure or the expiry of the signature says it will never come. */
  async function withoutTicket({
    ticket,
    signature,
    lastValidBlockHeight,
  }: OpenPurchase): Promise<PurchaseRead<SavedPurchase>> {
    const {
      value: [status],
    } = await connection.getSignatureStatuses([signature], { searchTransactionHistory: true })
    let slot: number
    if (status) {
      if (status.confirmationStatus !== "finalized" || status.err === null)
        return { stage: "sent", signature }
      slot = status.slot
    } else {
      const { blockHeight, absoluteSlot } = await connection.getEpochInfo("finalized")
      if (blockHeight === undefined || blockHeight <= lastValidBlockHeight)
        return { stage: "sent", signature }
      slot = absoluteSlot
    }
    const account = await connection.getAccountInfo(new PublicKey(ticket), {
      commitment: "finalized",
      minContextSlot: slot,
    })
    if (account) return { stage: "sent", signature }
    const close = () => end(ticket)
    return status ? { refused: true, close } : { notReceived: true, close }
  }

  async function readPurchase(): Promise<PurchaseRead<SavedPurchase>> {
    if (!current) throw new Error("There is no open purchase to read")
    const open = current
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
      return { refunded, close: () => end(open.ticket, { refunded: saved }) }
    }
    let delivered: SavedPurchase
    try {
      delivered = resultOf(data, Date.now())
    } catch (error) {
      reportError(error)
      throw error
    }
    return { delivered, close: () => end(open.ticket, { delivered }) }
  }

  return {
    readPool: (scope) => readPool(scope ? readConnection(scope) : connection),
    buy,
    readPurchase,
  }
}

/**
 * The RPC runs the purchase before it forwards it, so its own error means nothing was sent. The one exception is a
 * purchase that already landed, which it also reports as an error. A lost connection says neither.
 */
const refusedBeforeSending = (error: unknown) =>
  error instanceof SendTransactionError && !/already been processed/i.test(error.message)
