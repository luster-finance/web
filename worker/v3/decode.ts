// Byte-level decoders for the accounts and transactions the Edition V3 index reads. Pure; unit tested.
import bs58 from "bs58"

import type { ChainTransaction } from "./types"

export const CORE_PROGRAM = "CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d"
const SYSTEM_PROGRAM = "11111111111111111111111111111111"
// mpl-core instruction discriminators (u8): CreateV1 0, TransferV1 14, CreateV2 20, BurnV1 12.
const CORE: Record<number, string> = { 0: "create", 12: "burn", 14: "transfer", 20: "create" }

const key = (bytes: Uint8Array, at: number) => bs58.encode(bytes.subarray(at, at + 32))
const u32 = (bytes: Uint8Array, at: number) =>
  bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | ((bytes[at + 3] << 24) >>> 0)
const u128 = (bytes: Uint8Array, at: number) => {
  let v = 0n
  for (let i = 15; i >= 0; i--) v = (v << 8n) | BigInt(bytes[at + i])
  return v
}
const text = (bytes: Uint8Array, at: number): [string, number] => {
  const n = u32(bytes, at)
  return [new TextDecoder().decode(bytes.subarray(at + 4, at + 4 + n)), at + 4 + n]
}
export const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

// Metaplex Core AssetV1: key u8 (1), owner, update authority (tag u8 + pubkey), name, uri, then optional seq/plugins.
export function decodeAsset(bytes: Uint8Array) {
  if (bytes?.[0] !== 1 || bytes.length < 74) throw new Error("Not a Core AssetV1 account")
  const owner = key(bytes, 1)
  const tag = bytes[33]
  const authority = {
    type: ["none", "address", "collection"][tag] ?? "unknown",
    address: tag ? key(bytes, 34) : null,
  }
  const [name, next] = text(bytes, 66)
  const [uri] = text(bytes, next)
  return { owner, authority, name, uri }
}

/**
 * Core keeps the account of a burned asset, resized to its key alone: Uninitialized (0). Its Collect instruction
 * later hands that account to the System Program with the byte still in it.
 */
export const isBurnedAsset = (owner: string, bytes: Uint8Array) =>
  (owner === CORE_PROGRAM || owner === SYSTEM_PROGRAM) && bytes.length === 1 && bytes[0] === 0

// The draw program's Pool: discriminator, admin, seeded u8, settled u8, root [32], available u128, queue Vec<Pubkey>.
export const POOL_DISCRIMINATOR = [241, 154, 109, 4, 17, 177, 109, 188]
export function decodePool(bytes: Uint8Array) {
  if (!POOL_DISCRIMINATOR.every((b, i) => bytes[i] === b))
    throw new Error("Not an inventory pool account")
  const seeded = bytes[40],
    settled = bytes[41]
  const available = u128(bytes, 74)
  const length = u32(bytes, 90)
  const queue = Array.from({ length }, (_, i) => key(bytes, 94 + i * 32))
  return {
    admin: key(bytes, 8),
    seeded,
    settled,
    available,
    queue,
    pending: queue.length - settled,
  }
}

export const availableSerials = (mask: bigint, size: number) =>
  Array.from({ length: size }, (_, i) => i + 1).filter((s) => (mask >> BigInt(s - 1)) & 1n)

// Reads a `getTransaction` result (encoding "json") into the Core instructions it ran, outer and inner,
// plus the instruction names `program` logged. Other programs in the transaction can log the same names.
export function readTransaction(tx: ChainTransaction, program: string) {
  const message = tx.transaction.message
  const keys = [
    ...message.accountKeys,
    ...(tx.meta?.loadedAddresses?.writable ?? []),
    ...(tx.meta?.loadedAddresses?.readonly ?? []),
  ]
  // In the order they ran: each outer instruction, then the calls it made.
  const all = [
    ...message.instructions.map((ix, index) => ({ ix, index })),
    ...(tx.meta?.innerInstructions ?? []).flatMap(({ index, instructions }) =>
      instructions.map((ix) => ({ ix, index })),
    ),
  ].sort((a, b) => a.index - b.index)
  const core = []
  for (const { ix } of all) {
    if (keys[ix.programIdIndex] !== CORE_PROGRAM) continue
    const data = bs58.decode(ix.data)
    const kind = CORE[data[0]]
    if (!kind) continue
    const accounts = ix.accounts.map((i) => keys[i])
    // TransferV1 accounts: asset, collection, payer, authority, new_owner. CreateV1/V2: asset, collection, authority, payer, owner.
    core.push({
      kind,
      asset: accounts[0],
      authority: accounts[kind === "transfer" ? 3 : 2],
      owner: kind === "burn" ? null : (accounts[4] ?? null),
    })
  }
  const names: string[] = []
  const running: string[] = []
  for (const line of tx.meta?.logMessages ?? []) {
    const invoked = /^Program (\w+) invoke \[\d+\]$/.exec(line)?.[1]
    const name = /^Program log: Instruction: (\w+)$/.exec(line)?.[1]
    if (invoked) running.push(invoked)
    else if (/^Program \w+ (?:success$|failed: )/.test(line)) running.pop()
    else if (name && running.at(-1) === program) names.push(name)
  }
  return { keys, core, names, ok: !tx.meta?.err, slot: tx.slot, blockTime: tx.blockTime ?? null }
}

export function eventKind({ names, core }: ReturnType<typeof readTransaction>) {
  if (names.includes("SettleEcvrf")) return "settle"
  if (names.includes("RequestEcvrf")) return "request"
  if (names.includes("Seed")) return "seed"
  if (names.includes("Initialize")) return "initialize"
  if (core.some((c) => c.kind === "transfer")) return "transfer"
  if (core.some((c) => c.kind === "burn")) return "burn"
  return "other"
}
