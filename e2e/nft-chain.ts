// Local-validator helpers for the Demo V2 (coin_draw + Metaplex Core) e2e suite.
import {
  type Keypair,
  type PublicKey,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js"

import {
  coreProgram,
  drawInstruction,
  initializeInstruction,
  readDraw,
  readInventory,
} from "../src/contracts/coin-nft.ts"
import { connection } from "./chain.ts"

export { readDraw, readInventory }

export async function initializeNft(operator: Keypair) {
  if (await readInventory(connection)) return
  await sendAndConfirmTransaction(
    connection,
    new Transaction().add(await initializeInstruction(connection, operator.publicKey)),
    [operator],
  )
}

export async function drawNftAs(key: Keypair, times = 1) {
  for (let i = 0; i < times; i++) {
    if (!(await readInventory(connection))?.remaining) return
    const id = crypto.getRandomValues(new Uint8Array(16))
    await sendAndConfirmTransaction(
      connection,
      new Transaction().add(await drawInstruction(connection, key.publicKey, id)),
      [key],
    )
  }
}

// Core TransferV1 (discriminator 14, no compression proof). Optional accounts are passed as the Core program ID.
export async function transferNft(from: Keypair, asset: PublicKey, to: PublicKey) {
  const keys = [
    { pubkey: asset, isSigner: false, isWritable: true },
    { pubkey: coreProgram, isSigner: false, isWritable: false },
    { pubkey: from.publicKey, isSigner: true, isWritable: true },
    { pubkey: from.publicKey, isSigner: true, isWritable: false },
    { pubkey: to, isSigner: false, isWritable: false },
    { pubkey: coreProgram, isSigner: false, isWritable: false },
    { pubkey: coreProgram, isSigner: false, isWritable: false },
  ]
  const ix = new TransactionInstruction({
    programId: coreProgram,
    keys,
    data: Buffer.from([14, 0]),
  })
  return sendAndConfirmTransaction(connection, new Transaction().add(ix), [from])
}
