// A Solana devnet the tests control: 100 Core assets, the pool and their transactions. Used by the index tests
// and by scripts that serve it as JSON-RPC to a built Worker.
import { Keypair } from "@solana/web3.js"
import bs58 from "bs58"

import { CORE_PROGRAM, POOL_DISCRIMINATOR } from "../worker/v3/decode.ts"
import { addresses } from "../worker/v3/indexer.ts"
import type { ChainTransaction, Instruction, Rpc } from "../worker/v3/types"

export const config = { programId: "23zgpnQBPdeDgmb4dukJE9zouBhx2JWpVzaEq6TNdUzf" }
export const addr = await addresses(config)
export const buyer = Keypair.generate().publicKey.toBase58()
export const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64")
export const str = (s: string) => {
  const b = Buffer.from(s)
  const n = Buffer.alloc(4)
  n.writeUInt32LE(b.length)
  return Buffer.concat([n, b])
}

export function assetBytes(owner: string, serial: number) {
  return Buffer.concat([
    Buffer.from([1]),
    bs58.decode(owner),
    Buffer.from([2]),
    bs58.decode(addr.collection),
    str(`Coin #${serial}`),
    str(`https://testnet.luster.finance/inventory/v3/${String(serial).padStart(2, "0")}.json`),
    Buffer.from([0]),
  ])
}
export function poolBytes(available: bigint, queue: string[], settled: number) {
  const avail = Buffer.alloc(16)
  avail.writeBigUInt64LE(available & ((1n << 64n) - 1n))
  avail.writeBigUInt64LE(available >> 64n, 8)
  const len = Buffer.alloc(4)
  len.writeUInt32LE(queue.length)
  return Buffer.concat([
    Buffer.from(POOL_DISCRIMINATOR),
    Buffer.alloc(32),
    Buffer.from([100, settled]),
    Buffer.alloc(32),
    avail,
    len,
    ...queue.map((q) => bs58.decode(q)),
  ])
}
export const ALL = (1n << 100n) - 1n
export const fakeSig = (tag: string) =>
  bs58.encode(Buffer.concat([Buffer.from(tag), Buffer.alloc(64 - tag.length, 7)]))

// A chain the test controls: owners per serial, a pool, and transactions per address.
export function fakeChain() {
  const owners = Array.from({ length: 100 }, () => addr.pool)
  const chain = {
    owners,
    available: ALL,
    settled: 0,
    slot: 1000,
    txs: [] as { signature: string; slot: number; json: ChainTransaction }[],
    calls: 0,
  }
  const tx = (
    signature: string,
    slot: number,
    logs: string[],
    instructions: Instruction[],
    keys: string[],
  ) => ({
    signature,
    slot,
    json: {
      slot,
      blockTime: 1_800_000_000 + slot,
      meta: {
        err: null,
        logMessages: logs,
        innerInstructions: [{ index: 0, instructions }],
        loadedAddresses: { writable: [], readonly: [] },
      },
      transaction: { message: { accountKeys: keys, instructions: [] } },
    },
  })
  const seed = () => {
    const keys = [addr.pool, addr.collection, CORE_PROGRAM, ...addr.assets]
    chain.txs.push(
      tx(
        fakeSig("seed"),
        900,
        ["Program log: Instruction: Seed"],
        addr.assets.map((_, i) => ({
          programIdIndex: 2,
          accounts: [i + 3, 1, 0, 0, 0],
          data: bs58.encode(Buffer.from([20])),
        })),
        keys,
      ),
    )
  }
  // Transactions that touch the collection but move no asset (for paging tests).
  const noise = (n: number) => {
    for (let i = 0; i < n; i++)
      chain.txs.push(tx(fakeSig("noise" + i), ++chain.slot, [], [], [addr.collection, addr.pool]))
  }
  const settle = (serial: number) => {
    chain.slot += 10
    owners[serial - 1] = buyer
    chain.available &= ~(1n << BigInt(serial - 1))
    chain.settled++
    const keys = [buyer, addr.pool, addr.collection, CORE_PROGRAM, addr.assets[serial - 1]]
    chain.txs.push(
      tx(
        fakeSig("settle" + serial),
        chain.slot,
        ["Program log: Instruction: Settle"],
        [{ programIdIndex: 3, accounts: [4, 2, 0, 1, 0], data: bs58.encode(Buffer.from([14])) }],
        keys,
      ),
    )
    return chain.txs.at(-1)!.signature
  }
  const handlers: Record<string, (params: unknown[]) => unknown> = {
    getSignaturesForAddress: (params: unknown[]) => {
      const [address, { until, before, limit = 1000 }] = params as [
        string,
        { until?: string; before?: string; limit?: number },
      ]
      let list = chain.txs
        .filter((t) => t.json.transaction.message.accountKeys.includes(address))
        .sort((a, b) => b.slot - a.slot || (a.signature < b.signature ? 1 : -1))
      if (before) list = list.slice(list.findIndex((t) => t.signature === before) + 1)
      const stop = until ? list.findIndex((t) => t.signature === until) : -1
      return (stop >= 0 ? list.slice(0, stop) : list)
        .slice(0, limit)
        .map((t) => ({ signature: t.signature, slot: t.slot, err: null }))
    },
    getTransaction: ([sig]: unknown[]) => chain.txs.find((t) => t.signature === sig)?.json ?? null,
    getMultipleAccounts: () => ({
      context: { slot: chain.slot },
      value: owners.map((o, i) => ({ data: [b64(assetBytes(o, i + 1)), "base64"] })),
    }),
    getAccountInfo: () => ({
      context: { slot: chain.slot },
      value: {
        data: [
          b64(poolBytes(chain.available, Array(chain.settled).fill(buyer), chain.settled)),
          "base64",
        ],
      },
    }),
    getSlot: () => chain.slot + 3,
  }
  const rpc: Rpc = {
    call: async (method, params) => {
      chain.calls++
      return handlers[method](params)
    },
    batch: async (calls) => {
      chain.calls++
      return calls.map(([m, p]) => handlers[m](p))
    },
  }
  return Object.assign(chain, { seed, noise, settle, rpc })
}
