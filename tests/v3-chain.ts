// A Solana devnet the tests control: 100 Core assets, the pool and their transactions. Used by the index tests
// and by scripts that serve it as JSON-RPC to a built Worker.
import { Keypair } from "@solana/web3.js"
import bs58 from "bs58"

import { clusters } from "../src/clusters.ts"
import { CORE_PROGRAM, POOL_DISCRIMINATOR } from "../worker/v3/decode.ts"
import { addresses } from "../worker/v3/indexer.ts"
import type { AccountData, ChainTransaction, Instruction, Rpc } from "../worker/v3/types"

export const config = { programId: clusters.devnet.programId }
export const addr = await addresses(config)
// The same accounts in every run, so a page that shows them always looks the same.
const fixedKey = (n: number) => Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey.toBase58()
export const buyer = fixedKey(1)
export const stranger = fixedKey(2)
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
    str(`https://testnet.luster.finance/inventory/${String(serial).padStart(2, "0")}.json`),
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
const account = (bytes: Uint8Array, owner: string): AccountData => ({
  data: [b64(bytes), "base64"],
  owner,
})
/** What Core 0.15.3 leaves at the address of a burned asset, as read from a local validator. */
export const burnedAccount = account(Uint8Array.of(0), CORE_PROGRAM)
/** The same address after Core's Collect instruction took the rest of its lamports. */
export const collectedAccount = { ...burnedAccount, owner: "11111111111111111111111111111111" }
export const ALL = (1n << 100n) - 1n
export const fakeSig = (tag: string) =>
  bs58.encode(Buffer.concat([Buffer.from(tag), Buffer.alloc(64 - tag.length, 7)]))

const system = "11111111111111111111111111111111"
/** The log lines of one program call: its own lines and those of the calls it makes. */
export const ran = (program: string, lines: string[], depth = 1) => [
  `Program ${program} invoke [${depth}]`,
  ...lines,
  `Program ${program} success`,
]
const coreTransfer = ran(CORE_PROGRAM, ["Program log: Instruction: Transfer"], 2)
const relayer = fixedKey(3)
const receipt = fixedKey(4)
const record = fixedKey(5)

// A chain the test controls: owners per serial, a pool, and transactions per address.
export function fakeChain() {
  const owners = Array.from({ length: 100 }, () => addr.pool)
  const chain = {
    owners,
    /** Accounts that replace the asset of a serial. Null leaves its address without an account. */
    accounts: new Map<number, AccountData | null>(),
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
    outer: Instruction[] = [],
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
      transaction: { message: { accountKeys: keys, instructions: outer } },
    },
  })
  const seed = () => {
    const keys = [addr.pool, addr.collection, CORE_PROGRAM, ...addr.assets]
    chain.txs.push(
      tx(
        fakeSig("seed"),
        900,
        ran(config.programId, ["Program log: Instruction: Seed"]),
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
  const deliver = (serial: number) => {
    owners[serial - 1] = buyer
    chain.available &= ~(1n << BigInt(serial - 1))
    chain.settled++
  }
  const settle = (serial: number) => {
    chain.slot += 10
    deliver(serial)
    const keys = [buyer, addr.pool, addr.collection, CORE_PROGRAM, addr.assets[serial - 1]]
    chain.txs.push(
      tx(
        fakeSig("settle" + serial),
        chain.slot,
        ran(config.programId, ["Program log: Instruction: SettleEcvrf", ...coreTransfer]),
        [{ programIdIndex: 3, accounts: [4, 2, 0, 1, 0], data: bs58.encode(Buffer.from([14])) }],
        keys,
      ),
    )
    return chain.txs.at(-1)!.signature
  }
  // Synthetic transactions, not recorded ones. Instruction names, account order and calls follow
  // programs/gacha/src/ecvrf.rs and machine_accounts.rs in luster-finance/contracts at 43de8d9. Anchor passes
  // the program ID for an absent optional account. Instruction arguments and event data are left out.
  const none = config.programId
  const call = (
    name: string,
    accounts: string[],
    { lines = [], transfer }: { lines?: string[]; transfer?: string[] } = {},
  ) => {
    chain.slot += 10
    const keys = [...new Set([...accounts, ...(transfer ?? []), config.programId, CORE_PROGRAM])]
    const at = (key: string) => keys.indexOf(key)
    chain.txs.push(
      tx(
        fakeSig(name + chain.slot),
        chain.slot,
        ran(config.programId, [`Program log: Instruction: ${name}`, ...lines]),
        transfer
          ? [
              {
                programIdIndex: at(CORE_PROGRAM),
                accounts: transfer.map(at),
                data: bs58.encode(Buffer.from([14, 0])),
              },
            ]
          : [],
        keys,
        [{ programIdIndex: at(config.programId), accounts: accounts.map(at), data: "" }],
      ),
    )
    return chain.txs.at(-1)!
  }
  const ecvrf = {
    request: () =>
      call(
        "RequestEcvrf",
        [
          ...[buyer, receipt, record, "EcvrfConfig", "Sysvar1nstructions1111111111111111111111111"],
          ...[addr.pool, "PaidConfig", none, none, none, none, none, system],
        ],
        { lines: [1, 2, 3].flatMap(() => ran(system, [], 2)) },
      ),
    settle: (serial: number, { fails = false } = {}) => {
      const asset = addr.assets[serial - 1]
      const sent = call(
        "SettleEcvrf",
        [
          ...[relayer, receipt, record, buyer, addr.pool, none, none, none],
          ...[asset, CORE_PROGRAM, addr.collection, system],
        ],
        {
          lines: coreTransfer,
          transfer: [asset, addr.collection, relayer, addr.pool, buyer, system, CORE_PROGRAM],
        },
      )
      if (fails) {
        sent.json.meta!.err = { InstructionError: [0, { Custom: 7007 }] }
        sent.json.meta!.logMessages!.splice(
          -1,
          1,
          `Program ${config.programId} failed: custom program error: 0x1b5f`,
        )
      } else deliver(serial)
      return sent
    },
    refund: () => call("RefundEcvrf", [receipt, record, addr.pool, none]),
    claim: () => call("ClaimPayment", [addr.pool, receipt, buyer, buyer, none, none, none, none]),
  }
  /** A holder's own Core transfer, with the log lines of any other call in the same transaction. */
  const transfer = (serial: number, to: string, others: string[] = []) => {
    chain.slot += 10
    const keys = [owners[serial - 1], addr.collection, CORE_PROGRAM, addr.assets[serial - 1], to]
    owners[serial - 1] = to
    chain.txs.push(
      tx(
        fakeSig("transfer" + chain.slot),
        chain.slot,
        [...others, ...ran(CORE_PROGRAM, ["Program log: Instruction: Transfer"])],
        [],
        keys,
        [
          {
            programIdIndex: 2,
            accounts: [3, 1, 0, 0, 4],
            data: bs58.encode(Buffer.from([14, 0])),
          },
        ],
      ),
    )
    return chain.txs.at(-1)!
  }
  /** A Core burn of one coin. */
  const burn = (serial: number) => {
    chain.slot += 10
    const keys = [owners[serial - 1], addr.collection, CORE_PROGRAM, addr.assets[serial - 1]]
    chain.accounts.set(serial, burnedAccount)
    chain.txs.push(
      tx(
        fakeSig("burn" + chain.slot),
        chain.slot,
        ran(CORE_PROGRAM, ["Program log: Instruction: Burn"]),
        [],
        [...keys, system],
        [
          {
            programIdIndex: 2,
            accounts: [3, 1, 0, 2, 4, 2],
            data: bs58.encode(Buffer.from([12, 0])),
          },
        ],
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
      value: owners.map((o, i) => {
        const replaced = chain.accounts.get(i + 1)
        return replaced === undefined ? account(assetBytes(o, i + 1), CORE_PROGRAM) : replaced
      }),
    }),
    getAccountInfo: () => ({
      context: { slot: chain.slot },
      value: account(
        poolBytes(chain.available, Array(chain.settled).fill(buyer), chain.settled),
        config.programId,
      ),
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
  return Object.assign(chain, { seed, noise, settle, ecvrf, transfer, burn, rpc })
}
