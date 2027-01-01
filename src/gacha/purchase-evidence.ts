import {
  PublicKey,
  SolanaJSONRPCError,
  SolanaJSONRPCErrorCode,
  SystemProgram,
  type Connection,
} from "@solana/web3.js"
import bs58 from "bs58"

import { clusters } from "../clusters"
import {
  digest,
  EcvrfReadError,
  ecvrfRecordAddress,
  gachaProgram,
  poolAddress,
  readEcvrfDraw,
  readEcvrfProof,
  readTransaction,
  restoreEcvrfProof,
  verifyEcvrfProof,
  type EcvrfProof,
} from "../contracts/idl/sdk/gacha.mts"
import { nativeMint } from "../contracts/idl/sdk/payments.mts"
import { savedBlockValue } from "./block-value"
import { within } from "./deadline"
import type { OpenPurchase, SavedPurchase } from "./purchase-record"

type PublishedProof =
  | { kind: "found"; proof: unknown }
  | { kind: "missing" }
  | { kind: "unavailable" }

export type ReadPublished = (
  ticket: string,
  signature: string,
  signal?: AbortSignal,
) => Promise<PublishedProof>

async function drawAccountsClosed(
  connection: Connection,
  ticket: PublicKey,
  minContextSlot: number,
) {
  const {
    context,
    value: [draw, record],
  } = await connection.getMultipleAccountsInfoAndContext([ticket, ecvrfRecordAddress(ticket)], {
    commitment: "finalized",
    minContextSlot,
  })
  // The SDK also treats empty system accounts left by a transfer to a closed address as closed.
  const closed = (account: typeof draw) =>
    account === null ||
    (account?.data.length === 0 && account.owner.equals(SystemProgram.programId))
  return context.slot >= minContextSlot && closed(draw) && closed(record)
}

export const fetchPublishedProof: ReadPublished = async (ticket, signature, watchSignal) => {
  const { genesisHash, programId } = clusters.devnet
  const key = [genesisHash, programId, ticket, signature].map(encodeURIComponent).join("/")
  try {
    const timeout = AbortSignal.timeout(4_000)
    const response = await fetch(`/ecvrf-proofs/${key}.json`, {
      signal: watchSignal ? AbortSignal.any([watchSignal, timeout]) : timeout,
    })
    const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()
    if (
      response.status === 404 &&
      !type &&
      response.headers.get("cache-control") === "no-store" &&
      (await response.text()) === ""
    )
      return { kind: "missing" }
    if (response.status === 200 && type === "application/json")
      return { kind: "found", proof: await response.json() }
  } catch {
    // Read finalized transactions directly when the public copy cannot be fetched.
  }
  return { kind: "unavailable" }
}

function matchingCopy(
  { ticket, signature, requestId, paid }: OpenPurchase,
  buyer: string,
  value: unknown,
) {
  const copy = value as EcvrfProof | null
  const admission = copy?.admission
  if (
    copy?.format === "ecvrf-proof-1" &&
    admission?.ticket === ticket &&
    admission.signature === signature &&
    admission.pool === poolAddress.toBase58() &&
    admission.buyer === buyer &&
    admission.nonce === requestId &&
    admission.currency === nativeMint.toBase58() &&
    admission.amount === String(paid)
  )
    return copy
}

/** The longest wait for the link of a refund. The buyer hears of the refund without it. */
export const PAYOUT_READ_MS = 4_000
/** The settler pays right after the refund is decided. Later transfers to the ticket must not prolong the search. */
const PAYOUT_CANDIDATES = 20
const claimPayment = digest("global:claim_payment").subarray(0, 8)

/** The finalized transaction that paid the refund of this ticket to the buyer, called directly or by another program. */
async function readRefundPayout(
  connection: Connection,
  ticket: PublicKey,
  buyer: string,
  decidedSlot: number,
) {
  const deadline = performance.now() + PAYOUT_READ_MS
  const history = await connection.getSignaturesForAddress(
    ticket,
    { minContextSlot: decidedSlot },
    "finalized",
  )
  const candidates = history
    .filter(({ slot, err }) => err === null && slot >= decidedSlot)
    .reverse()
    .slice(0, PAYOUT_CANDIDATES)
  const expected = [
    poolAddress.toBase58(),
    ticket.toBase58(),
    buyer,
    buyer,
    // The program's own address stands for no token mint: the price was paid in SOL.
    gachaProgram.toBase58(),
  ]
  for (const { signature } of candidates) {
    // The caller stopped waiting by then.
    if (performance.now() >= deadline) return
    const tx = await readTransaction(connection, signature)
    if (tx?.meta?.err !== null || tx.transaction.signatures[0] !== signature) continue
    const { message } = tx.transaction
    const keys = message.getAccountKeys({ accountKeysFromLookups: tx.meta.loadedAddresses })
    const executed = [
      ...message.compiledInstructions,
      ...(tx.meta.innerInstructions ?? []).flatMap(({ instructions }) =>
        instructions.map(({ programIdIndex, accounts, data }) => ({
          programIdIndex,
          accountKeyIndexes: accounts,
          data: bs58.decode(data),
        })),
      ),
    ]
    const paid = executed.some(
      ({ programIdIndex, accountKeyIndexes, data }) =>
        keys.get(programIdIndex)?.equals(gachaProgram) &&
        claimPayment.every((byte, index) => data[index] === byte) &&
        expected.every((address, index) => {
          const account = accountKeyIndexes[index]
          return account !== undefined && keys.get(account)?.toBase58() === address
        }),
    )
    if (paid) return signature
  }
}

/** Keep the contract SDK's history distinctions here, where the signed purchase can disambiguate them. */
export async function readDraw(
  connection: Connection,
  open: OpenPurchase,
  buyer: string,
  readPublished: ReadPublished,
  watchConnection: (signal: AbortSignal) => Connection,
  signal?: AbortSignal,
) {
  const { signature, ticket, lastValidBlockHeight, confirmed } = open
  const address = new PublicKey(ticket)
  async function accountsAreAbsent(minContextSlot: number) {
    try {
      return await drawAccountsClosed(connection, address, minContextSlot)
    } catch (error) {
      if (
        error instanceof SolanaJSONRPCError &&
        error.code === SolanaJSONRPCErrorCode.JSON_RPC_SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED
      )
        return false
      throw error
    }
  }
  let missingTicket = false
  try {
    const snapshot = await readEcvrfDraw(connection, {
      ticket: address,
      purchaseSignature: signature,
    })
    return { kind: "draw", snapshot } as const
  } catch (error) {
    if (!(error instanceof EcvrfReadError)) throw error
    missingTicket = error.code === "ticketNotFound"
    // The SDK wraps missing transactions of closed draws as historyUnavailable.
    if (!missingTicket && (error.code !== "historyUnavailable" || !(await accountsAreAbsent(0))))
      throw error
  }

  const recover = async (known: boolean, absentAfterExpiry = false) => {
    const copy = await readPublished(ticket, signature, signal).catch(() => undefined)
    signal?.throwIfAborted()
    // Read the copy after checking the accounts. The settler publishes before closing.
    if (absentAfterExpiry && copy?.kind === "missing") return { kind: "notReceived" } as const
    const proof = copy?.kind === "found" ? matchingCopy(open, buyer, copy.proof) : undefined
    const outcome = proof?.outcome
    if (
      proof &&
      outcome &&
      (await verifyEcvrfProof(connection, proof, { ticket: address, purchaseSignature: signature }))
        .status === "verified"
    ) {
      if (outcome.status === "settled" && Array.isArray(proof.candidates))
        return {
          kind: "published",
          admission: proof.admission,
          candidates: proof.candidates,
          settlement: outcome.settlement,
        } as const
      // The proof verifies the refund decision. Both accounts can close only
      // after the price has been returned to the buyer in that proof.
      if (
        outcome.status === "refunded" &&
        (await accountsAreAbsent(outcome.slot).catch(() => false))
      )
        return {
          kind: "publishedRefund",
          paid: Number(proof.admission.amount),
          // The proof names the transaction that decided the refund, which is not the one that paid it.
          signature: await refundLink(outcome.slot),
        } as const
    }
    // A matching copy shows that the settler saw the purchase. Displaying a result still requires verification.
    return known || proof ? ({ kind: "unavailable" } as const) : ({ kind: "incomplete" } as const)
  }
  function refundLink(slot: number) {
    const limit = new AbortController()
    const linkSignal = signal ? AbortSignal.any([signal, limit.signal]) : limit.signal
    return within(
      PAYOUT_READ_MS,
      readRefundPayout(watchConnection(linkSignal), address, buyer, slot),
    ).catch((error: unknown) => {
      limit.abort(error)
      return undefined
    })
  }
  const recoverConfirmed = async (slot: number) =>
    (await accountsAreAbsent(slot)) ? recover(true) : ({ kind: "sent" } as const)

  const signatureStatus = () =>
    connection.getSignatureStatuses([signature], { searchTransactionHistory: true })
  const {
    value: [status],
  } = await signatureStatus()
  if (confirmed === true)
    return recoverConfirmed(status?.slot ?? (await connection.getSlot("finalized")))
  if (status) {
    if (status.confirmationStatus !== "finalized") return { kind: "sent" } as const
    if (status.err === null) return recoverConfirmed(status.slot)
    return (await accountsAreAbsent(status.slot))
      ? ({ kind: "refused" } as const)
      : ({ kind: "sent" } as const)
  }

  const { blockHeight, absoluteSlot } = await connection.getEpochInfo("finalized")
  if (blockHeight === undefined || blockHeight <= lastValidBlockHeight)
    return missingTicket ? ({ kind: "sent" } as const) : recover(false)
  if (!missingTicket) return recover(false)
  // Recheck after observing expiry, so a null from an RPC behind that finalized slot
  // cannot rule out a purchase accepted near the end of its lifetime.
  const {
    context,
    value: [endStatus],
  } = await signatureStatus()
  if (endStatus) {
    if (endStatus.confirmationStatus === "finalized" && endStatus.err === null)
      return recoverConfirmed(endStatus.slot)
    // A positive status is handled on the next read, including a finalized failure.
    return { kind: "sent" } as const
  }
  if (context.slot < absoluteSlot) return recover(false)
  if (!(await accountsAreAbsent(absoluteSlot))) return recover(false)
  return recover(false, true)
}

/** Verify the purchase from history, using the published copy or close event only if necessary. */
export async function verifySavedProof(
  connection: Connection,
  result: SavedPurchase,
  readPublished: ReadPublished = fetchPublishedProof,
): Promise<"verified" | "mismatch" | "unavailable"> {
  const { ticket, purchaseSignature } = result
  if (!purchaseSignature) return "unavailable"
  const expected = { ticket: new PublicKey(ticket), purchaseSignature }
  const history = { ...expected, settlementSignature: result.signature }
  let proof: EcvrfProof
  try {
    proof = await readEcvrfProof(connection, history).catch(async (error) => {
      if (!(await drawAccountsClosed(connection, expected.ticket, result.slot))) throw error
      const published = await readPublished(ticket, purchaseSignature)
      return published.kind === "found"
        ? (published.proof as EcvrfProof)
        : restoreEcvrfProof(connection, history)
    })
  } catch {
    return "unavailable"
  }
  const { status } = await verifyEcvrfProof(connection, proof, expected)
  if (status !== "verified") return status
  const { outcome, admission, candidates } = proof
  return outcome.status === "settled" &&
    outcome.signature === result.signature &&
    outcome.settlement.position === result.serial &&
    savedBlockValue(outcome.settlement) === result.blockValue &&
    Number(admission.acceptedSlot) === result.slot &&
    admission.buyer === result.buyer &&
    candidates?.length === result.poolBefore
    ? "verified"
    : "mismatch"
}
