import { Buffer } from "buffer"

import { ed25519 } from "@noble/curves/ed25519"
import {
  ComputeBudgetProgram,
  Ed25519Program,
  PACKET_DATA_SIZE,
  PublicKey,
  SendTransactionError,
  Transaction,
  VersionedTransaction,
  type Connection,
  type Message,
  type TransactionInstruction,
} from "@solana/web3.js"
import bs58 from "bs58"

import type { WalletRefusal } from "../client-errors/event"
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
import type { WalletSignature } from "../wallet-access"
import { savedBlockValue } from "./block-value"
import { NoAnswer, within } from "./deadline"
import { DrawQuoteRejected } from "./draw-quote"
import { DRAW_COMPUTE_UNIT_PRICE_MICROLAMPORTS } from "./network-cost"
import { PREPARE_MS, type BuyOutcome, type PurchaseRead, type PurchaseServices } from "./purchase"
import { readDraw, type ReadPublished } from "./purchase-evidence"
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
/** Do not keep an approval open past the lifetime of a normal Worker quote. */
const SIGN_MS = 90_000
/** An older blockhash may have expired during approval. Fast signatures add no read. */
const CHECK_HEIGHT_AFTER_MS = 45_000
/** The longest wait for the answer to one sending. Later, only the chain says whether it arrived. */
export const SEND_MS = 10_000
const lighthouseProgram = new PublicKey("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95")

function readWalletTransaction(bytes: Uint8Array) {
  if (bytes.length > PACKET_DATA_SIZE) return null
  try {
    const approved = VersionedTransaction.deserialize(bytes)
    const { message, signatures } = approved
    if (!Buffer.from(approved.serialize()).equals(Buffer.from(bytes))) return null
    return { message, signatures }
  } catch {
    return null
  }
}

function validateWalletPurchase(original: Message, bytes: Uint8Array): Uint8Array | WalletRefusal {
  const signed = readWalletTransaction(bytes)
  if (!signed) return "wallet_malformed"
  const { message, signatures } = signed
  if (message.version !== "legacy") return "wallet_version"
  const { accountKeys, header, instructions } = message
  if (!accountKeys[0]?.equals(original.accountKeys[0]!)) return "wallet_fee_payer"
  if (message.recentBlockhash !== original.recentBlockhash) return "wallet_blockhash"
  const originalIndex = new Map(original.accountKeys.map((key, index) => [key.toBase58(), index]))
  const signers = accountKeys.slice(0, header.numRequiredSignatures)
  if (
    header.numRequiredSignatures !== original.header.numRequiredSignatures ||
    signers.some((key) => {
      const index = originalIndex.get(key.toBase58())
      return index === undefined || !original.isAccountSigner(index)
    })
  )
    return "wallet_signers"
  if (new Set(accountKeys.map((key) => key.toBase58())).size !== accountKeys.length)
    return "wallet_malformed"

  const used = new Set([0])
  const originalPrograms = original.programIds()
  const budget = new Set<number>()
  let preserved = 0
  for (const [index, ix] of instructions.entries()) {
    const program = accountKeys[ix.programIdIndex]
    if (!program || ix.accounts.some((key) => !accountKeys[key])) return "wallet_malformed"
    used.add(ix.programIdIndex)
    ix.accounts.forEach((key) => used.add(key))
    if (program.equals(ComputeBudgetProgram.programId)) {
      const data = Buffer.from(bs58.decode(ix.data))
      const tag = data[0]
      if (
        tag === undefined ||
        ix.accounts.length !== 0 ||
        budget.has(tag) ||
        !validBudgetInstruction(tag, data)
      )
        return "wallet_compute_budget"
      budget.add(tag)
      if (tag !== 3) continue
      if (ix.data !== original.instructions[0]?.data) return "wallet_priority_fee"
    }
    if (program.equals(lighthouseProgram)) {
      if (!isLighthouseAssertion(bs58.decode(ix.data), ix.accounts.length))
        return "wallet_lighthouse"
      continue
    }
    if (!originalPrograms.some((expected) => expected.equals(program))) return "wallet_program"
    const expected = original.instructions[preserved++]
    if (
      !expected ||
      !program.equals(original.accountKeys[expected.programIdIndex]!) ||
      ix.data !== expected.data ||
      ix.accounts.length !== expected.accounts.length ||
      ix.accounts.some(
        (key, i) => !accountKeys[key]!.equals(original.accountKeys[expected.accounts[i]!]!),
      )
    )
      return "wallet_instructions"
    const previous = instructions[index - 1]
    if (
      program.equals(gachaProgram) &&
      (!previous || !accountKeys[previous.programIdIndex]?.equals(Ed25519Program.programId))
    )
      return "wallet_quote_order"
  }
  if (preserved !== original.instructions.length) return "wallet_instructions"
  if (used.size !== accountKeys.length) return "wallet_malformed"

  // Solana's signer and writable flags apply to a key across the whole message.
  if (
    accountKeys.some((key, index) => {
      const before = originalIndex.get(key.toBase58())
      return (
        message.isAccountWritable(index) !==
        (before !== undefined && original.isAccountWritable(before))
      )
    })
  )
    return "wallet_account_role"

  const messageBytes = message.serialize()
  if (
    !signatures.every((signature, i) =>
      ed25519.verify(signature, messageBytes, signers[i]!.toBytes(), { zip215: false }),
    )
  )
    return "wallet_signature"
  return signatures[0]!
}

function isLighthouseAssertion(data: Uint8Array, accounts: number) {
  const tag = data[0]
  // LighthouseInstruction assigns 0 and 1 to memory operations.
  if (data.length < 3 || tag === undefined || tag < 2 || tag > 17) return false
  if (tag === 4) return accounts === 2 // Account delta
  if (tag === 15) return accounts === 0 // Clock
  if (tag === 16) return accounts >= 3 // Merkle tree, including proof accounts
  return accounts === 1
}

function validBudgetInstruction(tag: number, data: Buffer) {
  if (tag === 3) return data.length === 9 // SetComputeUnitPrice
  if (data.length !== 5) return false
  const value = data.readUInt32LE(1)
  if (tag === 1) return value >= 32 * 1024 && value <= 256 * 1024 && value % 1024 === 0
  return (tag === 2 || tag === 4) && value > 0 // SetComputeUnitLimit or SetLoadedAccountsDataSizeLimit
}

const approvalClock = () => ({ monotonic: performance.now(), wall: Date.now() })
const elapsed = (start: ReturnType<typeof approvalClock>, end = approvalClock()) =>
  Math.max(0, end.monotonic - start.monotonic, end.wall - start.wall)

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
  /** Whether the buyer signs with the wallet Privy holds for them. */
  embeddedWallet: () => boolean
  signal: AbortSignal
  quote: (request: {
    buyer: string
    requestId: string
    price: number
    signal: AbortSignal
  }) => Promise<IssuedQuote>
  readPublished: ReadPublished
  signTransaction: (
    bytes: Uint8Array,
    buyer: string,
    hideWalletUI: boolean,
  ) => Promise<WalletSignature>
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
  readConnection,
  genesisHash,
  buyer: address,
  price,
  record,
  active,
  canSign,
  embeddedWallet,
  signal,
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
  let retryEnd: string | undefined
  // Reported once per purchase, however often saving it fails.
  let unsavedConfirmation: string | undefined

  function prepare(
    deadline: number,
    canStart: Parameters<PurchaseServices<SavedPurchase>["buy"]>[0]["canStart"],
  ) {
    const ms = Math.min(PREPARE_MS, deadline - performance.now())
    let walletReady = true
    return beforeSigning(
      ms,
      signal,
      async ({ signal, check, read }) => {
        const rpc = readConnection({ signal, read })
        if ((await rpc.getGenesisHash()) !== genesisHash)
          throw new Error("The RPC is on another network")
        const config = await readPaidConfig(rpc)
        if (!config) throw new Error("There is no payment configuration")
        // Get the freshest blockhash after any waits for the other reads, just before the quote.
        const { blockhash, lastValidBlockHeight } = await rpc.getLatestBlockhash("confirmed")
        const blockhashAt = approvalClock()
        check()
        walletReady = (await canSign()) && active()
        check()
        // Every quote counts against the buyer's limit, so a purchase that was given up asks for none.
        if (!(await canStart({ signal }))) return "abandoned" as const
        if (!walletReady) return "walletUnavailable" as const
        check()
        const random = crypto.getRandomValues(new Uint8Array(8))
        // The window includes the round trip to request a quote, starting after wallet connection.
        const quotedAt = approvalClock()
        const paid = await quote({
          buyer: address,
          requestId: Buffer.from(random).toString("hex"),
          price,
          signal,
        })
        check()
        const requestId = encodeTimedRequestId(decodeQuote(paid.quote).expiresAt, random)
        const ticket = machineTicket(poolAddress, buyer, requestId)
        const quoteMs = checkQuote(paid, { buyer, ticket, price, signer: config.quoteSigner })
        if (!(await canStart({ signal, when: "quoteReceived" }))) return "abandoned" as const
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
        }).add(
          ComputeBudgetProgram.setComputeUnitPrice({
            microLamports: DRAW_COMPUTE_UNIT_PRICE_MICROLAMPORTS,
          }),
          ...instructions,
        )
        return {
          requestId: requestId.toString("hex"),
          ticket: ticket.toBase58(),
          transaction,
          lastValidBlockHeight,
          blockhashAt,
          quotedAt,
          quoteMs: Math.min(SIGN_MS, quoteMs),
        }
      },
      PREPARATION_RETRY_MS,
    ).catch((error: unknown) => {
      if (!walletReady && error instanceof NoAnswer) return "walletUnavailable" as const
      throw error
    })
  }

  const buy: PurchaseServices<SavedPurchase>["buy"] = async ({
    deadline,
    walletOpens,
    signed,
    canStart,
    submitted,
    hideWalletUI,
  }) => {
    const follow = (saved: OpenPurchase) => {
      current = saved
      signed(saved.signature, saved.ticket)
      return "sent" as const
    }
    let running = false
    const purchase = async (): Promise<BuyOutcome> => {
      running = true
      const saved = record.read().open
      if (saved) return follow(saved)
      try {
        // A purchase that could not be saved must not cost the buyer a quote and a signature first.
        await record.ready()
      } catch (error) {
        reportError(error)
        return "unprepared"
      }
      let prepared: Awaited<ReturnType<typeof prepare>>
      try {
        prepared = await prepare(deadline, canStart)
      } catch (error) {
        if (error instanceof DrawQuoteRejected)
          return error.reason === "LegacyRequestId" ? "reload" : "paused"
        if (error instanceof RpcRateLimit) return "limited"
        if (signal.aborted) return "unprepared"
        console.warn("The purchase could not be prepared", error)
        return "unprepared"
      }
      if (typeof prepared === "string") return prepared
      const { transaction, blockhashAt, quotedAt, quoteMs, ...purchase } = prepared
      const readHeight = () => within(SEND_MS, connection.getBlockHeight("confirmed"))
      let unsigned: Uint8Array
      let signMs: number
      try {
        const remaining = quoteMs - elapsed(quotedAt)
        if (remaining <= 0) return "unprepared"
        const waiting = await beforeSigning(remaining, signal, async ({ signal }) => {
          while (await canStart({ signal, when: "beforeWallet" })) {
            if (elapsed(blockhashAt) < CHECK_HEIGHT_AFTER_MS) return null
            if ((await readHeight()) > purchase.lastValidBlockHeight)
              return "signatureExpired" as const
            // Another menu can open while the height is being read.
            if (await canStart({ signal, when: "openingWallet" })) return null
          }
          return "abandoned" as const
        })
        if (waiting) return waiting
        if (!active()) return "unprepared"
        unsigned = transaction.serialize({ requireAllSignatures: false, verifySignatures: false })
        signMs = quoteMs - elapsed(quotedAt)
        if (signMs <= 0) return "unprepared"
        walletOpens()
        if (!active()) return "unprepared"
        signal.throwIfAborted()
      } catch {
        return "unprepared"
      }
      let bytes: Uint8Array
      let approvedAt: ReturnType<typeof approvalClock>
      try {
        const answer = await within(signMs, signTransaction(unsigned, address, hideWalletUI()))
        // A wallet that lost its connection connects again on the next press.
        if (answer === "walletDidNotSign")
          return !active() || (await canSign().catch(() => false)) ? answer : "walletUnavailable"
        approvedAt = approvalClock()
        if (elapsed(quotedAt, approvedAt) >= quoteMs) return "signatureTimeout"
        // Over an ArrayBuffer the constructor is only a view, so slice makes the copy that is checked and sent.
        bytes = new Uint8Array(answer).slice()
      } catch (error) {
        if (error instanceof NoAnswer) return "signatureTimeout"
        return isCancellation(error) ? "cancelled" : "unprepared"
      }
      const signature = validateWalletPurchase(transaction.compileMessage(), bytes)
      if (typeof signature === "string") {
        reportError(new Error(signature))
        // Retry in Privy's confirmation signs with a newer blockhash. It is not sent, and the next press starts over.
        return signature === "wallet_blockhash" && embeddedWallet()
          ? "signatureExpired"
          : "unprepared"
      }
      if (!active()) return "unprepared"
      const height =
        elapsed(blockhashAt, approvedAt) >= CHECK_HEIGHT_AFTER_MS
          ? await readHeight().catch(() => undefined)
          : undefined
      if (!active()) return "unprepared"
      if (!(await canSign().catch(() => false)) || !active()) return "walletUnavailable"
      if (height !== undefined && height > purchase.lastValidBlockHeight) return "signatureExpired"
      const open: OpenPurchase = {
        ...purchase,
        paid: price,
        signature: bs58.encode(signature),
      }
      const onTime = () => elapsed(quotedAt) < quoteMs
      try {
        // Saving can wait for another tab, so the last checks before the send run right before the write.
        if (!(await record.open(open, () => onTime() && active())))
          return onTime() ? "unprepared" : "signatureExpired"
      } catch (error) {
        // Unsaved, a reload could not find it again and might charge the buyer twice.
        reportError(error)
        return "unprepared"
      }
      current = open
      signed(open.signature, open.ticket)
      try {
        const sending = connection.sendRawTransaction(bytes, { preflightCommitment: "confirmed" })
        submitted({
          ticket: open.ticket,
          signature: open.signature,
          signedAt: approvedAt.monotonic,
          accepted: sending.then(
            (signature) => signature === open.signature,
            () => false,
          ),
        })
        await within(SEND_MS, sending)
      } catch (error) {
        if (!refusedBeforeSending(error)) throw error
        await end(open.ticket, { still: active })
        return "refused"
      }
      return "sent"
    }
    let outcome: BuyOutcome | null = null
    try {
      outcome = await lock(record.key, purchase)
    } catch (error) {
      // Once it runs, nobody may know whether it was sent. Without the lock, nothing was asked for.
      if (running) throw error
      reportError(error)
    }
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

  /**
   * This page's reads rely on it even when the browser refuses to save it, so every read tries to save it again. Later
   * updates wait behind this one, so the answer goes to the page without waiting for it.
   */
  function confirm(open: OpenPurchase) {
    open.confirmed = true
    record.confirm(open.signature).catch((error: unknown) => {
      if (unsavedConfirmation !== open.signature) reportError(error)
      unsavedConfirmation = open.signature
    })
  }

  async function readPurchase(timeout?: AbortSignal): Promise<PurchaseRead<SavedPurchase>> {
    if (!current) throw new Error("There is no open purchase to read")
    const open = current
    const delivery = (delivered: SavedPurchase) => ({
      delivered,
      canReopen: () => record.hasOpen(open.ticket),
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
    const refund = (paid: number, signature?: string) => {
      const refunded = { paid, ...(signature && { signature }) }
      const saved = {
        ...refunded,
        ticket: open.ticket,
        at: Date.now(),
        purchaseSignature: open.signature,
      }
      return {
        refunded,
        close: (still: () => boolean) => end(open.ticket, { refunded: saved, still }),
      }
    }
    const saved = record.read()
    const sameOpen = saved.open?.ticket === open.ticket && saved.open.signature === open.signature
    if (retryEnd === open.signature && saved.open && !sameOpen) {
      current = saved.open
      retryEnd = undefined
      const { ticket, signature, paid } = current
      return { stage: "sent", ticket, signature, paid }
    }
    const history = record.history(open, saved)
    if (history.result) return delivery(history.result)
    const confirmedInStorage =
      saved.open?.signature === open.signature && saved.open.confirmed === true
    if (confirmedInStorage || history.confirmed) open.confirmed = true
    const signal = sameOpen && confirmedInStorage ? timeout : undefined
    const watchConnection = (signal: AbortSignal) =>
      readConnection({ signal, read: (run) => run() })
    const read = await readDraw(
      signal ? watchConnection(signal) : connection,
      open,
      address,
      readPublished,
      watchConnection,
      signal,
    )
    if (read.kind === "unavailable") {
      confirm(open)
      return { stage: "resultUnavailable", signature: open.signature, unread: true }
    }
    if (read.kind === "published") {
      confirm(open)
      const delivered = savedResult(read.admission, read.settlement, read.candidates.length)
      return delivery(delivered)
    }
    if (read.kind === "publishedRefund") {
      confirm(open)
      return refund(read.paid, read.signature)
    }
    if (read.kind === "sent" || read.kind === "incomplete")
      return { stage: "sent", signature: open.signature, unread: read.kind === "incomplete" }
    if (read.kind === "refused")
      return { refused: true, close: (still) => end(open.ticket, { still }) }
    if (read.kind === "notReceived")
      return {
        notReceived: true,
        async close(here) {
          try {
            const closed = await record.closeUnreceived(
              open,
              () => here() && current === open && !open.confirmed,
            )
            if (closed) {
              if (current === open) current = undefined
              retryEnd = undefined
              return
            }
          } catch (error) {
            reportError(error)
          }
          retryEnd = open.signature
          return false
        },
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
    return delivery(delivered)
  }

  return {
    readPool: (scope) => readPool(scope ? readConnection(scope) : connection),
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
  /^Transaction simulation failed(?::|$)/i.test(error.transactionError.message) &&
  !/already been processed/i.test(error.transactionError.message)
