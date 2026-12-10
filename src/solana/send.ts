// One user-signed transaction, from instructions to confirmation. Nothing is sent without the wallet's
// signature, and nothing is sent if the wallet returns a message other than the one it was shown.
import {
  ComputeBudgetProgram,
  type Connection,
  type PublicKey,
  SendTransactionError,
  Transaction,
  type TransactionInstruction,
} from "@solana/web3.js"
import bs58 from "bs58"

import { receipt as analyticsReceipt } from "../analytics/browser"
import { errorDetails } from "../errors.ts"
import type { TradeAction } from "../market/trade"

export type SendStage = "sign" | "send" | "confirm"
export class SignatureCancelled extends Error {}
export class ExpiredSubmission extends Error {
  constructor() {
    super(
      "The transaction expired. The RPC found no record of this signature. Review the order before trying again.",
    )
  }
}

export class PendingTrade extends Error {
  constructor(
    readonly key: string,
    readonly signature: string,
    readonly check: () => Promise<string>,
    readonly receipt?: string,
  ) {
    super("Confirmation is pending. Check this transaction again before starting another.")
  }
}

interface Submission {
  signature: string
  lastValidBlockHeight: number
  receipt?: string
}

type StatusReader = Pick<Connection, "getSignatureStatuses" | "getBlockHeight">
function forget(key: string, record: Submission) {
  if (localStorage.getItem(key) === JSON.stringify(record)) localStorage.removeItem(key)
}

async function confirmSubmission(connection: StatusReader, key: string, record: Submission) {
  const { signature, lastValidBlockHeight } = record
  const status = async (history: boolean) =>
    (await connection.getSignatureStatuses([signature], { searchTransactionHistory: history }))
      .value[0]
  const pending = () =>
    new PendingTrade(
      key,
      signature,
      () => confirmSubmission(connection, key, record),
      record.receipt,
    )
  const until = Date.now() + 30_000
  for (let delay = 400; ; delay = Math.min(delay * 1.5, 3000)) {
    let seen = await status(false).catch(() => null)
    const expired =
      !seen && (await connection.getBlockHeight("finalized").catch(() => 0)) > lastValidBlockHeight
    if (expired || Date.now() >= until) {
      seen = await status(true).catch(() => {
        throw pending()
      })
      if (expired && seen === null) {
        forget(key, record)
        throw new ExpiredSubmission()
      }
    }
    if (seen && ["confirmed", "finalized"].includes(seen.confirmationStatus ?? "")) {
      forget(key, record)
      if (seen.err)
        throw Object.assign(
          new Error("The transaction failed on chain: " + JSON.stringify(seen.err)),
          { signature },
        )
      return signature
    }
    if (expired || Date.now() >= until) throw pending()
    await new Promise((resolve) => setTimeout(resolve, delay))
  }
}

/** An ambiguous previous send is reconciled before reading or building another order. */
export async function checkPrevious(connection: StatusReader, key: string) {
  const saved = localStorage.getItem(key)
  if (!saved) return
  const record = JSON.parse(saved) as Submission
  const signature = await confirmSubmission(connection, key, record)
  return { signature, receipt: record.receipt ?? "Previous transaction confirmed" }
}

export async function signAndSend(
  connection: Connection,
  payer: PublicKey,
  instructions: TransactionInstruction[],
  onStage: (stage: SendStage) => void,
  key: string,
  receipt: string,
  operation: TradeAction["kind"],
) {
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed")
  const tx = new Transaction({ feePayer: payer, blockhash, lastValidBlockHeight }).add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 }),
    ...instructions,
  )
  const { signTransaction } = await import("../privy.ts")
  onStage("sign")
  const signedBytes = await signTransaction(
    tx.serialize({ requireAllSignatures: false, verifySignatures: false }),
    payer.toBase58(),
  ).catch((error: unknown) => {
    const { message, code } = errorDetails(error)
    if (code === 4001 || /reject|denied|cancel/i.test(message)) throw new SignatureCancelled()
    throw error
  })
  const signed = Transaction.from(signedBytes)
  if (
    !signed.signature ||
    !signed.serializeMessage().equals(tx.serializeMessage()) ||
    !signed.verifySignatures()
  )
    throw new Error(
      "The wallet returned a transaction that differs from the one shown. Nothing was sent.",
    )
  const signature = bs58.encode(signed.signature)
  const record = { signature, lastValidBlockHeight, receipt }
  localStorage.setItem(key, JSON.stringify(record))
  analyticsReceipt("remember", operation, signature)
  onStage("send")
  try {
    await connection.sendRawTransaction(signedBytes, { preflightCommitment: "confirmed" })
  } catch (error) {
    if (
      error instanceof SendTransactionError &&
      /simulation failed/i.test(error.transactionError.message) &&
      !/already (?:been )?processed/i.test(error.transactionError.message)
    ) {
      forget(key, record)
      const logs = error.logs
      throw Object.assign(new Error(error.message), { logs })
    }
  }
  onStage("confirm")
  return confirmSubmission(connection, key, record)
}
