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

import { signTransaction } from "../privy.ts"

export type SendStage = "sign" | "send" | "confirm"

export async function signAndSend(
  connection: Connection,
  payer: PublicKey,
  instructions: TransactionInstruction[],
  onStage: (stage: SendStage) => void,
  computeUnits = 300_000,
) {
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed")
  const tx = new Transaction({ feePayer: payer, blockhash, lastValidBlockHeight }).add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: computeUnits }),
    ...instructions,
  )
  onStage("sign")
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
  const signature = bs58.encode(signed.signature)
  onStage("send")
  try {
    await connection.sendRawTransaction(signedBytes, { preflightCommitment: "confirmed" })
  } catch (error) {
    if (error instanceof SendTransactionError) {
      const logs = await error.getLogs(connection).catch(() => error.logs)
      throw Object.assign(new Error(error.message), { logs })
    }
    throw error
  }
  onStage("confirm")
  for (let delay = 400; ; delay = Math.min(delay * 1.5, 3000)) {
    const {
      value: [seen],
    } = await connection.getSignatureStatuses([signature])
    if (seen?.err)
      throw Object.assign(
        new Error("The transaction failed on chain: " + JSON.stringify(seen.err)),
        { signature },
      )
    if (["confirmed", "finalized"].includes(seen?.confirmationStatus ?? "")) return signature
    if ((await connection.getBlockHeight("confirmed")) > lastValidBlockHeight)
      throw new Error("The transaction expired before it was confirmed. Nothing changed.")
    await new Promise((resolve) => setTimeout(resolve, delay))
  }
}
