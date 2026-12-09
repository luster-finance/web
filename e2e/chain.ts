// Local-validator helpers for the e2e suite: fund keys, initialize the inventory and draw as another wallet.
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  Transaction,
  sendAndConfirmTransaction,
  PublicKey,
} from "@solana/web3.js"

import config from "../src/contracts/clusters.json" with { type: "json" }
import {
  decodeInventory,
  drawInstruction,
  initializeInstruction,
  inventoryAddress,
} from "../src/contracts/gacha.ts"

export const LOCAL_RPC = "http://127.0.0.1:18899"
export const programId = new PublicKey(config.devnet.programId)
export const connection = new Connection(LOCAL_RPC, "confirmed")

export async function fund(...keys: Keypair[]) {
  for (const key of keys) {
    const sig = await connection.requestAirdrop(key.publicKey, 2 * LAMPORTS_PER_SOL)
    await connection.confirmTransaction(
      { signature: sig, ...(await connection.getLatestBlockhash()) },
      "confirmed",
    )
  }
}

export async function initialize(operator: Keypair) {
  if (await connection.getAccountInfo(inventoryAddress(programId))) return
  await sendAndConfirmTransaction(
    connection,
    new Transaction().add(initializeInstruction(programId, operator.publicKey)),
    [operator],
  )
}

export async function inventory() {
  return decodeInventory(programId, await connection.getAccountInfo(inventoryAddress(programId)))
}

export async function drawAs(key: Keypair, times = 1) {
  for (let i = 0; i < times; i++) {
    const { count, remaining } = await inventory()
    if (!remaining) return
    await sendAndConfirmTransaction(
      connection,
      new Transaction().add(drawInstruction(programId, key.publicKey, count)),
      [key],
    )
  }
}

export const newKey = () => Keypair.generate()
