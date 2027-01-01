import { Database } from "bun:sqlite"
import { describe, expect, jest, spyOn, test } from "bun:test"
import { readFileSync } from "node:fs"

import { PublicKey } from "@solana/web3.js"
import bs58 from "bs58"

import { settlements } from "../src/edition/recent-draws"
import { short } from "../src/ui"
import type { Inventory, Transfer, Detail, Events } from "../src/v3/types"
import { holder, wasDrawn } from "../src/v3/view"
import { handleV3, indexRun } from "../worker/v3/api.ts"
import {
  availableSerials,
  CORE_PROGRAM,
  decodeAsset,
  decodePool,
  eventKind,
  readTransaction,
} from "../worker/v3/decode.ts"
import {
  addedTables,
  addresses,
  missingColumns,
  rpcClient,
  runIndex,
} from "../worker/v3/indexer.ts"
import { d1FromSqlite } from "../worker/v3/sqlite-d1.ts"
import type {
  AccountData,
  ChainTransaction,
  IndexDb,
  IndexEnv,
  Statement,
} from "../worker/v3/types"
import { testChain } from "./purchase-fixture"
import {
  ALL,
  addr,
  assetBytes,
  burnedAccount,
  buyer,
  collectedAccount,
  config,
  fakeChain,
  poolBytes,
  ran,
  stranger,
} from "./v3-chain"

const fetchMetadata = async (uri: string) => ({
  name: "Coin " + uri.match(/(\d+)\.json$/)![1],
  attributes: [{ trait_type: "Serial", value: Number(uri.match(/(\d+)\.json$/)![1]) }],
})
// The same file that `wrangler d1 migrations apply` runs before a deploy and before a local Worker starts.
const schema = readFileSync("migrations/0001_index.sql", "utf8")
const indexed = () => {
  const sqlite = new Database(":memory:")
  sqlite.exec(schema)
  return sqlite
}
const setup = () => {
  const sqlite = indexed()
  const db = d1FromSqlite(sqlite)
  const chain = fakeChain()
  let t = 1_000_000
  const run = () =>
    runIndex({
      db,
      rpc: chain.rpc,
      config,
      fetchMetadata,
      clock: () => (t += 1000),
      pause: async () => {},
    })
  return { sqlite, db, chain, run, env: { INDEX_DB: db, V3_PROGRAM_ID: config.programId } }
}
const api = async <const P extends string>(env: IndexEnv, path: P, at = 2_000_000_000_000) => {
  const { status, body } = await handleV3(new Request("http://x/api/v3" + path), env, null, at)
  expect(status).toBe(200)
  return body as unknown as P extends `/assets/${string}`
    ? Detail
    : P extends `/tx/${string}`
      ? {
          indexed: boolean
          event: unknown
          transfers: (Pick<Transfer, "from" | "to" | "kind" | "slot"> & {
            asset: string
            serial: number
          })[]
        }
      : P extends `/events${string}`
        ? Events
        : Inventory
}
const log = (name: string) => `Program log: Instruction: ${name}`

const endpoint = "https://rpc.example/private-key"
const second = "https://second.example/private-key"
/**
 * The chain behind the index's own JSON-RPC client. As a validator does, it refuses a transaction whose version is
 * above the one the request allows. An entry of `answers` replaces the first endpoint's reply for its signature.
 */
const served = (chain: ReturnType<typeof fakeChain>, urls = [endpoint]) => {
  const answers = new Map<string, () => Response>()
  const direct = chain.rpc
  const rpc = rpcClient(
    urls,
    async (url, init) => {
      const { method, params } = JSON.parse(init.body as string) as {
        method: string
        params: [string, { maxSupportedTransactionVersion?: number }?]
      }
      const body = (reply: object) => Response.json({ jsonrpc: "2.0", id: 1, ...reply })
      if (method === "getTransaction") {
        const [signature, { maxSupportedTransactionVersion: highest = -1 } = {}] = params
        const answer = url === endpoint && answers.get(signature)
        if (answer) return answer()
        const { version } = chain.txs.find((tx) => tx.signature === signature)?.json ?? {}
        if (typeof version === "number" && version > highest)
          return body({
            error: {
              code: -32015,
              message: `Transaction version (${version}) is not supported by the requesting client. ${endpoint}`,
            },
          })
      }
      return body({ result: await direct.call(method, params) })
    },
    async () => {},
  )
  return { rpc, answers }
}

describe("decoders", () => {
  test("the index follows the same PDAs as the drawing wallet", async () => {
    const { poolAddress, collectionAddress, assetAddress } =
      await import("../src/contracts/idl/sdk/gacha.mts")
    expect([addr.pool, addr.collection, ...addr.assets]).toEqual(
      [poolAddress, collectionAddress, ...addr.assets.map((_, i) => assetAddress(i + 1))].map((a) =>
        a.toBase58(),
      ),
    )
  })

  test("Core AssetV1 owner, collection, name and URI", () => {
    const a = decodeAsset(assetBytes(buyer, 7))
    expect(a).toEqual({
      owner: buyer,
      authority: { type: "collection", address: addr.collection },
      name: "Coin #7",
      uri: "https://testnet.luster.finance/inventory/07.json",
    })
    expect(() => decodeAsset(Buffer.from([2, 0]))).toThrow()
  })
  test("pool availability bitmask and queue", () => {
    const p = decodePool(poolBytes(ALL & ~(1n << 9n), [buyer], 0))
    expect(p.seeded).toBe(100)
    expect(p.pending).toBe(1)
    expect(availableSerials(p.available, 100)).toHaveLength(99)
    expect(availableSerials(p.available, 100)).not.toContain(10)
  })
  test("the pool reads the same through the program's own IDL", async () => {
    const chain = testChain()
    await chain.set({ stock: ALL & ~(1n << 41n), seeded: 100, busy: true })
    const { data } = (await chain.rpc.getAccountInfo(new PublicKey(addr.pool)))!
    const { admin, ...pool } = decodePool(data)
    expect(pool).toMatchObject({
      seeded: 100,
      settled: 0,
      pending: 1,
      available: ALL & ~(1n << 41n),
    })
    expect(admin).toBe(chain.facts.treasury)
  })
  test("transactions: inner Core transfers and program instruction names", () => {
    const chain = fakeChain()
    chain.settle(10)
    const read = readTransaction(chain.txs[0].json, config.programId)
    expect(read.core).toEqual([
      { kind: "transfer", asset: addr.assets[9], authority: addr.pool, owner: buyer },
    ])
    expect(eventKind(read)).toBe("settle")
  })
  for (const [name, core, kind] of [
    ["SettleEcvrf", "transfer", "settle"],
    ["RequestEcvrf", null, "request"],
    ["Seed", "create", "seed"],
    ["Initialize", null, "initialize"],
    ["RefundEcvrf", null, "other"],
    ["ClaimPayment", null, "other"],
    ["SettleEcvrfLater", "transfer", "transfer"],
    ["PreSettle", "transfer", "transfer"],
    [null, "transfer", "transfer"],
    [null, "burn", "burn"],
    [null, null, "other"],
  ] as const)
    test(`${name ?? "no instruction"} with ${core ?? "no Core call"} is ${kind}`, () => {
      expect(
        eventKind({
          ...readTransaction(fakeChain().transfer(10, buyer).json, config.programId),
          names: name ? [name] : [],
          core: core ? [{ kind: core, asset: addr.assets[9], authority: buyer, owner: buyer }] : [],
        }),
      ).toBe(kind)
    })
  test("instruction names count only when this program logged them", () => {
    const chain = fakeChain()
    const kind = (json: (typeof chain.txs)[number]["json"], logs: string[]) =>
      eventKind(
        readTransaction({ ...json, meta: { ...json.meta, logMessages: logs } }, config.programId),
      )
    const settled = chain.ecvrf.settle(10).json
    const own = settled.meta!.logMessages!
    expect(kind(settled, [...ran(stranger, [log("RequestEcvrf")]), ...own])).toBe("settle")
    expect(kind(settled, [...own, ...ran(stranger, [log("Seed")])])).toBe("settle")
    // Called by another program, whose own name does not count.
    const nested = own.map((line) => line.replace("[2]", "[3]").replace("[1]", "[2]"))
    expect(kind(settled, ran(stranger, [log("RequestEcvrf"), ...nested]))).toBe("settle")
    // A name logged by a program this one calls does not count, and its own next lines still do.
    const requested = chain.ecvrf.request().json
    expect(
      kind(
        requested,
        ran(config.programId, [...ran(stranger, [log("SettleEcvrf")], 2), log("RequestEcvrf")]),
      ),
    ).toBe("request")
    expect(kind(settled, ran(stranger, [log("SettleEcvrf")]))).toBe("transfer")
  })
})

describe("version 1 transactions", () => {
  test("a recorded transaction reads into its accounts, calls and instruction names", async () => {
    const tx = (await Bun.file("tests/fixtures/transaction-v1.json").json()) as ChainTransaction
    expect(tx.version).toBe(1)
    const program = "DwnaUnQcmQGnxgvSnXvWcWpSC6NQvtVpfHfcSEsTbcm5"
    const read = readTransaction(tx, program)
    expect(read).toEqual({
      keys: tx.transaction.message.accountKeys,
      core: [],
      names: ["CloseOrderProgress"],
      ok: true,
      slot: 537036156,
      blockTime: tx.blockTime!,
    })
    expect(eventKind(read)).toBe("other")
    expect(eventKind(readTransaction(tx, config.programId))).toBe("other")
  })

  const start = async (urls?: string[]) => {
    const { sqlite, db, chain, env } = setup()
    const { rpc, answers } = served(chain, urls)
    chain.rpc = rpc
    let at = 1_000_000
    const run = () =>
      runIndex({
        db,
        rpc,
        config,
        fetchMetadata,
        clock: () => (at += 1000),
        pause: async () => {},
      })
    chain.seed()
    await run()
    const rows = async () => [
      (
        await db
          .prepare(
            "SELECT signature, slot, block_time, ok, kind, assets FROM v3_events ORDER BY signature",
          )
          .all()
      ).results,
      (await db.prepare("SELECT * FROM v3_transfers ORDER BY signature, asset").all()).results,
      (await db.prepare("SELECT * FROM v3_queue").all()).results,
    ]
    const owners = async (serial: number) =>
      (await api(env, `/assets/${serial}`)).history.map(({ from, to }) => [from, to])
    /** What an operator runs once the Worker reads the version. See docs/TECHNOLOGY.md. */
    const requeue = async () => {
      for (const sql of readFileSync("worker/v3/requeue-unread.sql", "utf8").split(/;\s*$/m))
        if (sql.trim()) await db.prepare(sql).run()
    }
    return { chain, sqlite, db, env, answers, run, rows, owners, requeue }
  }

  test("a version 1 settlement is read, and so is the transaction after it", async () => {
    const { chain, env, run, owners } = await start()
    const settled = chain.ecvrf.settle(10)
    settled.json.version = 1
    const next = chain.transfer(10, stranger)
    expect(await run()).toMatchObject({ events: 2, backlog: 0, historyError: null })
    const list = await api(env, "/events?limit=50")
    expect(settlements(list).map(({ signature, serial }) => [signature, serial])).toEqual([
      [settled.signature, 10],
    ])
    expect(list.items[0]).toMatchObject({ signature: next.signature, kind: "transfer" })
    expect(await owners(10)).toEqual([
      [buyer, stranger],
      [addr.pool, buyer],
      [null, addr.pool],
    ])
  })

  test("an unread version is recorded with its reason and logged, and later history continues", async () => {
    const { chain, env, run, owners } = await start()
    const settled = chain.ecvrf.settle(10)
    settled.json.version = 2
    const next = chain.transfer(10, stranger)
    const later = chain.transfer(10, buyer)
    const logged = spyOn(console, "error").mockImplementation(() => {})
    try {
      expect(await run()).toMatchObject({ events: 2, backlog: 0 })
      expect(logged.mock.calls).toEqual([
        [
          "Index transaction not read",
          JSON.stringify({
            signature: settled.signature,
            slot: settled.slot,
            reason: "unsupported-version",
            source: "pool",
          }),
        ],
      ])
    } finally {
      logged.mockRestore()
    }
    expect((await api(env, `/tx/${settled.signature}`)).event).toMatchObject({
      slot: settled.slot,
      ok: false,
      kind: "unsupported-version",
    })
    expect((await api(env, `/tx/${next.signature}`)).indexed).toBe(true)
    // The coin's owner before `next` is in the unread transaction, so it is unknown and never the pool.
    expect(await owners(10)).toEqual([
      [stranger, buyer],
      [null, stranger],
      [null, addr.pool],
    ])
    expect(later.slot).toBeGreaterThan(next.slot)
    expect(await run()).toMatchObject({ events: 0, backlog: 0, historyError: null })
  })

  test("reading recorded transactions again fills them in, and a second time adds nothing", async () => {
    const { chain, run, rows, owners, requeue } = await start()
    const settled = chain.ecvrf.settle(10)
    settled.json.version = 2
    chain.transfer(10, stranger)
    chain.ecvrf.settle(11)
    const logged = spyOn(console, "error").mockImplementation(() => {})
    try {
      await run()
      const skipped = await rows()
      // Still unread: the same record again.
      await requeue()
      await run()
      expect(await rows()).toEqual(skipped)
      settled.json.version = 1
      await requeue()
      await requeue()
      await run()
    } finally {
      logged.mockRestore()
    }
    const filled = await rows()
    expect(filled.map((table) => table.length)).toEqual([4, 103, 0])
    expect(await owners(10)).toEqual([
      [buyer, stranger],
      [addr.pool, buyer],
      [null, addr.pool],
    ])
    await requeue()
    await run()
    expect(await rows()).toEqual(filled)
  })

  const emptySummary = { count: 0, oldestAt: null }
  const nullReply = () => Response.json({ jsonrpc: "2.0", id: 1, result: null })
  const captureHistory = () => {
    type Entry = {
      message: string
      startedAt: number
      trigger: string
      unread: Record<string, { count: number; oldestAt: number | null }>
    }
    let latest: (Entry & { level: "log" | "warn" }) | undefined
    const capture = (level: "log" | "warn") => (entry: Entry) => {
      if (entry.message === "Index history checked") latest = { ...entry, level }
    }
    const logs = spyOn(console, "log").mockImplementation(capture("log"))
    const warnings = spyOn(console, "warn").mockImplementation(capture("warn"))
    const errors = spyOn(console, "error").mockImplementation(() => {})
    return {
      latest: () => latest,
      restore: () => {
        logs.mockRestore()
        warnings.mockRestore()
        errors.mockRestore()
      },
    }
  }

  test.each([
    ["A", "unavailable", 5],
    ["B", "unsupported-version", 1],
  ] as const)("index history reconciliation with fixture %s", async (_, kind, attempts) => {
    const { chain, env, run, answers, owners, requeue, rows } = await start()
    const settled = chain.ecvrf.settle(10)
    const onward = chain.transfer(10, stranger)
    if (kind === "unavailable") answers.set(settled.signature, nullReply)
    else settled.json.version = 2

    const history = captureHistory()
    try {
      for (let i = 1; i < attempts; i++) {
        expect(await run()).toMatchObject({ backlog: 2, historyError: null })
        expect(history.latest()).toMatchObject({
          level: "log",
          unread: { unavailable: emptySummary, "unsupported-version": emptySummary },
        })
      }
      expect(await run()).toMatchObject({ backlog: 0, historyError: expect.any(String) })
      const first = await api(env, "/inventory")
      const summary = {
        unavailable: emptySummary,
        "unsupported-version": emptySummary,
        [kind]: { count: 1, oldestAt: first.index.indexedAt },
      }

      answers.delete(settled.signature)
      settled.json.version = 1
      expect(await run()).toMatchObject({ backlog: 0, historyError: null, events: 0 })
      const next = await api(env, "/inventory")
      expect(next.index.historyError).toBeNull()
      expect(next.counts).toEqual(first.counts)
      expect(history.latest()).toMatchObject({
        level: "warn",
        startedAt: next.index.indexedAt,
        trigger: "local",
        unread: summary,
      })
      expect(await owners(10)).toEqual([
        [null, stranger],
        [null, addr.pool],
      ])

      await requeue()
      await requeue()
      expect((await api(env, `/tx/${settled.signature}`)).event).toMatchObject({ kind })
      expect(await run()).toMatchObject({ backlog: 0, historyError: null, events: 1 })
      expect(history.latest()).toMatchObject({
        level: "log",
        unread: { unavailable: emptySummary, "unsupported-version": emptySummary },
      })
      expect((await api(env, `/tx/${settled.signature}`)).transfers).toHaveLength(1)
      expect((await api(env, `/tx/${onward.signature}`)).transfers).toHaveLength(1)
      expect(await owners(10)).toEqual([
        [buyer, stranger],
        [addr.pool, buyer],
        [null, addr.pool],
      ])
      const repaired = await rows()
      await requeue()
      await run()
      expect(await rows()).toEqual(repaired)
    } finally {
      history.restore()
    }
  })

  test("index history reconciliation over several updates", async () => {
    const { chain, env, run, answers, owners, requeue } = await start()
    const first = chain.ecvrf.settle(10)
    first.json.version = 2
    const history = captureHistory()
    try {
      await run()
      const firstAt = (await api(env, "/inventory")).index.indexedAt
      const second = chain.ecvrf.settle(11)
      second.json.version = 2
      chain.transfer(11, stranger)
      await run()
      const secondAt = (await api(env, "/inventory")).index.indexedAt
      expect(history.latest()?.unread).toEqual({
        unavailable: emptySummary,
        "unsupported-version": { count: 2, oldestAt: firstAt },
      })

      let latest: ReturnType<typeof chain.transfer> | undefined
      await requeue()
      answers.set(first.signature, () => {
        latest = chain.transfer(10, stranger)
        return Response.json({ jsonrpc: "2.0", id: 1, result: first.json })
      })
      answers.set(second.signature, nullReply)
      expect(await run()).toMatchObject({ backlog: 1, events: 1, historyError: null })
      expect(latest).toBeDefined()
      expect(history.latest()?.unread).toEqual({
        unavailable: emptySummary,
        "unsupported-version": { count: 1, oldestAt: secondAt },
      })
      expect((await api(env, `/tx/${latest!.signature}`)).indexed).toBe(false)
      expect((await api(env, `/tx/${second.signature}`)).event).toMatchObject({
        kind: "unsupported-version",
      })

      for (let i = 0; i < 3; i++) {
        await requeue()
        expect(await run()).toMatchObject({ backlog: 2, historyError: null })
        expect(history.latest()?.unread["unsupported-version"]).toEqual({
          count: 1,
          oldestAt: secondAt,
        })
      }
      expect(await run()).toMatchObject({ backlog: 0, events: 1, historyError: expect.any(String) })
      expect(history.latest()?.unread).toEqual({
        unavailable: { count: 1, oldestAt: secondAt },
        "unsupported-version": emptySummary,
      })
      expect(await owners(10)).toEqual([
        [null, stranger],
        [addr.pool, buyer],
        [null, addr.pool],
      ])
      expect(await owners(11)).toEqual([
        [null, stranger],
        [null, addr.pool],
      ])

      second.json.version = 1
      answers.delete(second.signature)
      await requeue()
      expect(await run()).toMatchObject({ backlog: 0, events: 1, historyError: null })
      expect(history.latest()?.unread).toEqual({
        unavailable: emptySummary,
        "unsupported-version": emptySummary,
      })
      expect(await owners(10)).toEqual([
        [buyer, stranger],
        [addr.pool, buyer],
        [null, addr.pool],
      ])
      expect(await owners(11)).toEqual([
        [buyer, stranger],
        [addr.pool, buyer],
        [null, addr.pool],
      ])
    } finally {
      history.restore()
    }
  })

  test("index history reconciliation from a stored checkpoint", async () => {
    const { db, run } = await start()
    const earlier = 998_000
    await db.batch([
      db
        .prepare(
          `INSERT INTO v3_events (signature, slot, ok, kind, indexed_at) VALUES (?, 800, 0, 'unavailable', ?)`,
        )
        .bind("fixture", earlier),
      db.prepare("UPDATE v3_meta SET value = ? WHERE key = 'history_at'").bind("1001000"),
    ])
    const history = captureHistory()
    try {
      expect(await run()).toMatchObject({ backlog: 0, events: 0, historyError: null })
      expect(history.latest()?.unread).toEqual({
        unavailable: { count: 1, oldestAt: earlier },
        "unsupported-version": emptySummary,
      })
    } finally {
      history.restore()
    }
  })

  test("index history reconciliation across an update", async () => {
    const { chain, db, env, run, owners, requeue } = await start()
    const settled = chain.ecvrf.settle(10)
    settled.json.version = 2
    chain.transfer(10, stranger)
    const log = spyOn(console, "error").mockImplementation(() => {})
    try {
      await run()
      settled.json.version = 1
      await requeue()
      const pending = () => db.prepare("SELECT signature FROM v3_queue").all()
      expect((await pending()).results.map(({ signature }) => signature)).toEqual([
        settled.signature,
      ])

      expect(
        (
          await db
            .prepare(
              `SELECT signature, slot, address, misses FROM v3_queue WHERE signature NOT IN (SELECT signature FROM v3_events) ORDER BY slot, signature LIMIT ?`,
            )
            .bind(4)
            .all()
        ).results,
      ).toEqual([])
      await db
        .prepare("DELETE FROM v3_queue WHERE signature IN (SELECT signature FROM v3_events)")
        .run()
      expect((await pending()).results).toEqual([])
      expect(await run()).toMatchObject({ backlog: 0, events: 0 })
      expect((await api(env, `/tx/${settled.signature}`)).transfers).toHaveLength(0)

      await requeue()
      expect(await run()).toMatchObject({ backlog: 0, events: 1 })
      expect(await owners(10)).toEqual([
        [buyer, stranger],
        [addr.pool, buyer],
        [null, addr.pool],
      ])
    } finally {
      log.mockRestore()
    }
  })

  test("index history reconciliation with an existing queue", async () => {
    const { chain, sqlite, env, run, answers } = await start()
    const settled = chain.ecvrf.settle(10)
    settled.json.version = 2
    const history = captureHistory()
    try {
      await run()
      sqlite.exec(`INSERT OR IGNORE INTO v3_queue (signature, slot, address)
        SELECT signature, slot, 'requeue' FROM v3_events WHERE kind IN ('unsupported-version', 'unavailable');
        DELETE FROM v3_events WHERE kind IN ('unsupported-version', 'unavailable')
          AND signature IN (SELECT signature FROM v3_queue);`)
      settled.json.version = 1
      answers.set(settled.signature, nullReply)
      expect(await run()).toMatchObject({ backlog: 1, events: 0 })
      expect(history.latest()).toMatchObject({ level: "warn", unread: null })
      expect((await api(env, `/tx/${settled.signature}`)).transfers).toHaveLength(0)

      answers.delete(settled.signature)
      expect(await run()).toMatchObject({ backlog: 0, events: 1 })
      expect(history.latest()).toMatchObject({
        level: "log",
        unread: {
          unavailable: emptySummary,
          "unsupported-version": emptySummary,
        },
      })
      expect((await api(env, `/tx/${settled.signature}`)).transfers).toHaveLength(1)
    } finally {
      history.restore()
    }
  })

  test.each(["read", "save"] as const)("history logging after a %s failure", async (fault) => {
    const { chain, sqlite, db, env, run } = await start()
    const settled = chain.ecvrf.settle(10)
    const log = spyOn(console, "log").mockImplementation(() => {})
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    const prepare = db.prepare.bind(db)
    const failure = new Error("Synthetic read failure")
    if (fault === "read") {
      db.prepare = (sql) => {
        const statement = prepare(sql)
        return sql.includes("SELECT COUNT(*) FROM v3_queue") || sql.includes("AS history_at")
          ? {
              ...statement,
              first: async () => {
                throw failure
              },
            }
          : statement
      }
    } else {
      sqlite.exec(`CREATE TRIGGER fixture_fail BEFORE UPDATE ON v3_meta WHEN NEW.key = 'history_error'
        BEGIN SELECT RAISE(ABORT, 'Synthetic save failure'); END`)
    }
    try {
      const result = await run().catch((error: unknown) => error)
      if (fault === "read") expect(result).toBe(failure)
      else
        expect(result).toMatchObject({ message: expect.stringContaining("Synthetic save failure") })
      expect((await api(env, `/tx/${settled.signature}`)).transfers).toHaveLength(1)
      expect([...log.mock.calls, ...warn.mock.calls]).toEqual([
        [
          expect.objectContaining({
            message: "Index history checked",
            startedAt: 1_002_000,
            historyAt: 1_002_000,
            historyCommitted: true,
            unread:
              fault === "read"
                ? null
                : { unavailable: emptySummary, "unsupported-version": emptySummary },
          }),
        ],
      ])
      expect(warn.mock.calls).toHaveLength(fault === "read" ? 1 : 0)
    } finally {
      log.mockRestore()
      warn.mockRestore()
    }
  })

  test("history logging distinguishes the previous checkpoint", async () => {
    const { chain, run } = await start()
    const log = spyOn(console, "log").mockImplementation(() => {})
    const errors = spyOn(console, "error").mockImplementation(() => {})
    chain.rpc.call = async () => {
      throw new Error("Fixture history failure")
    }
    try {
      expect(await run()).toMatchObject({ historyError: "Fixture history failure" })
      expect(log.mock.calls).toEqual([
        [
          expect.objectContaining({
            message: "Index history checked",
            startedAt: 1_002_000,
            historyAt: 1_001_000,
            historyCommitted: false,
          }),
        ],
      ])
    } finally {
      log.mockRestore()
      errors.mockRestore()
    }
  })

  const rpcError = (code: number) => () =>
    Response.json({ jsonrpc: "2.0", id: 1, error: { code, message: "Refused" } })
  const extra = `${second}?fixture=value`

  test.each([
    ["standard", [endpoint, second]],
    ["alternate", [extra, endpoint, second]],
  ] as const)("later transfers appear once with the %s service configuration", async (_, urls) => {
    const { chain, env, run, rows } = await start([...urls])
    const earlier = chain.ecvrf.settle(10)
    earlier.json.version = 2
    const next = chain.transfer(10, stranger)
    const logged = spyOn(console, "error").mockImplementation(() => {})
    try {
      expect(await run()).toMatchObject({
        events: 1,
        backlog: 0,
        historyError: expect.stringContaining("recorded as unsupported-version"),
      })
      expect((await api(env, `/tx/${earlier.signature}`)).event).toMatchObject({
        kind: "unsupported-version",
      })
      expect((await api(env, `/tx/${next.signature}`)).event).toMatchObject({ kind: "transfer" })
      const saved = await rows()
      expect(await run()).toMatchObject({ events: 0, backlog: 0, historyError: null })
      expect(await rows()).toEqual(saved)
    } finally {
      logged.mockRestore()
    }
  })

  for (const code of [-32015, -32602])
    test(`an RPC that answers ${code} leaves the transaction to the next one`, async () => {
      const { chain, answers, env, run } = await start([endpoint, second])
      const settled = chain.ecvrf.settle(10)
      answers.set(settled.signature, rpcError(code))
      expect(await run()).toMatchObject({ events: 1, backlog: 0, historyError: null })
      expect((await api(env, `/tx/${settled.signature}`)).event).toMatchObject({ kind: "settle" })
    })

  for (const [reply, answer] of [
    ["is offline", () => Promise.reject(new TypeError("offline")) as never],
    ["is rate-limited", () => new Response("", { status: 429 })],
    ["refuses the request", rpcError(-32602)],
    ["answers without transaction data", () => Response.json({})],
  ] as [string, () => Response][])
    test(`a version is unread only when every RPC says so, not while one ${reply}`, async () => {
      const { chain, answers, env, run } = await start([extra, endpoint, second])
      const settled = chain.ecvrf.settle(10)
      settled.json.version = 2
      answers.set(settled.signature, answer)
      const logged = spyOn(console, "error").mockImplementation(() => {})
      try {
        expect(await run()).toMatchObject({ events: 0, backlog: 1 })
        expect((await api(env, `/tx/${settled.signature}`)).indexed).toBe(false)
        answers.clear()
        expect(await run()).toMatchObject({ events: 0, backlog: 0 })
      } finally {
        logged.mockRestore()
      }
      expect((await api(env, `/tx/${settled.signature}`)).event).toMatchObject({
        kind: "unsupported-version",
      })
    })

  test("a settlement comes from the pool, also after an unrelated unread transaction", async () => {
    const { chain, run, owners, requeue } = await start()
    chain.noise(1)
    chain.txs.at(-1)!.json.version = 2
    chain.ecvrf.settle(10)
    chain.ecvrf.settle(11)
    const next = chain.transfer(11, stranger)
    const expected = [
      [addr.pool, buyer],
      [null, addr.pool],
    ]
    const logged = spyOn(console, "error").mockImplementation(() => {})
    try {
      expect(await run()).toMatchObject({ events: 3, backlog: 0 })
      expect(await owners(10)).toEqual(expected)
      expect(await owners(11)).toEqual([[buyer, stranger], ...expected])
      expect(next.slot).toBe(chain.slot)
      await requeue()
      await run()
      expect(await owners(10)).toEqual(expected)
    } finally {
      logged.mockRestore()
    }
  })

  test("a coin that moves twice in one transaction ends with its last receiver", async () => {
    const { chain, run, owners } = await start()
    // The pool sends coin 10 to the buyer in a call of the first instruction. The second one sends it on.
    const { json } = chain.ecvrf.settle(10)
    const { accountKeys, instructions } = json.transaction.message
    accountKeys.push(stranger)
    const at = (key: string) => accountKeys.indexOf(key)
    instructions.push({
      programIdIndex: at(CORE_PROGRAM),
      accounts: [addr.assets[9], addr.collection, buyer, buyer, stranger].map(at),
      data: bs58.encode(Buffer.from([14, 0])),
    })
    chain.owners[9] = stranger
    await run()
    expect((await owners(10))[0]).toEqual([addr.pool, stranger])
    // Two instructions of the holder: back to the buyer, then to the pool.
    const twice = chain.transfer(10, buyer).json.transaction.message
    twice.accountKeys.push(addr.pool)
    twice.instructions.push({
      ...twice.instructions[0]!,
      accounts: [3, 1, 4, 4, twice.accountKeys.length - 1],
    })
    chain.owners[9] = addr.pool
    await run()
    expect((await owners(10))[0]).toEqual([stranger, addr.pool])
    chain.settle(10)
    await run()
    expect((await owners(10))[0]).toEqual([addr.pool, buyer])
  })

  test("a transaction the RPC did not return can be read again", async () => {
    const { chain, answers, env, run, owners, requeue } = await start()
    const settled = chain.ecvrf.settle(10)
    answers.set(settled.signature, () => Response.json({ jsonrpc: "2.0", id: 1, result: null }))
    const logged = spyOn(console, "error").mockImplementation(() => {})
    try {
      for (let i = 0; i < 5; i++) await run()
    } finally {
      logged.mockRestore()
    }
    expect((await api(env, `/tx/${settled.signature}`)).event).toMatchObject({
      kind: "unavailable",
    })
    answers.clear()
    await requeue()
    expect(await run()).toMatchObject({ events: 1, backlog: 0 })
    expect((await owners(10))[0]).toEqual([addr.pool, buyer])
  })

  test("reading a settlement again corrects a later transfer recorded as from the pool", async () => {
    const { chain, db, answers, run, owners, requeue } = await start()
    const settled = chain.ecvrf.settle(10)
    const next = chain.transfer(10, stranger)
    answers.set(settled.signature, () => Response.json({ jsonrpc: "2.0", id: 1, result: null }))
    const logged = spyOn(console, "error").mockImplementation(() => {})
    try {
      for (let i = 0; i < 5; i++) await run()
    } finally {
      logged.mockRestore()
    }
    // An earlier Worker took the previous owner from the transfer before the settlement.
    await db
      .prepare("UPDATE v3_transfers SET from_owner = ? WHERE signature = ?")
      .bind(addr.pool, next.signature)
      .run()
    answers.clear()
    await requeue()
    expect(await run()).toMatchObject({ events: 1, backlog: 0 })
    expect(await owners(10)).toEqual([
      [buyer, stranger],
      [addr.pool, buyer],
      [null, addr.pool],
    ])
  })

  for (const [failure, answer] of [
    ["a network failure", () => Promise.reject(new TypeError("offline")) as never],
    ["an HTTP error", () => new Response("", { status: 503 })],
    ["a reply that is not JSON", () => new Response("<html>")],
    ["a reply without a transaction", () => Response.json({ jsonrpc: "2.0", id: 1, result: {} })],
    [
      "another RPC error",
      () =>
        Response.json({
          jsonrpc: "2.0",
          id: 1,
          error: { code: -32602, message: "Invalid params" },
        }),
    ],
    [
      "an error without a message",
      () => Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32015 } }),
    ],
  ] as [string, () => Response][])
    test(`${failure} keeps the transaction and everything after it queued`, async () => {
      const { chain, answers, env, run } = await start()
      const settled = chain.ecvrf.settle(10)
      const next = chain.transfer(10, stranger)
      answers.set(settled.signature, answer)
      const logged = spyOn(console, "error").mockImplementation(() => {})
      try {
        for (let i = 0; i < 6; i++) expect(await run()).toMatchObject({ events: 0, backlog: 2 })
      } finally {
        logged.mockRestore()
      }
      expect((await api(env, `/tx/${settled.signature}`)).indexed).toBe(false)
      answers.clear()
      expect(await run()).toMatchObject({ events: 2, backlog: 0, historyError: null })
      expect((await api(env, `/tx/${next.signature}`)).transfers).toMatchObject([
        { from: buyer, to: stranger },
      ])
    })
})

describe("index schema", () => {
  for (const path of [
    "/inventory?limit=1",
    "/events?limit=50",
    "/assets/10",
    "/inventory?limit=20&owner=" + buyer,
  ])
    test(`${path.split("=" + buyer)[0]} takes one D1 round trip and never prepares the schema`, async () => {
      const { db, run } = setup()
      await run()
      let trips = 0
      const sent: string[] = []
      const count =
        <A extends unknown[], T>(call: (...args: A) => T) =>
        (...args: A) => {
          trips++
          return call(...args)
        }
      const bound = new WeakMap<object, Statement>()
      const prepare = (sql: string) => {
        sent.push(sql)
        const wrap = (statement: Statement): Statement => {
          const wrapped: Statement = {
            bind: (...values) => wrap(statement.bind(...values)),
            all: count(() => statement.all()),
            first: count(() => statement.first()),
            run: count(() => statement.run()),
          }
          bound.set(wrapped, statement)
          return wrapped
        }
        return wrap(db.prepare(sql))
      }
      const counted: IndexDb = {
        prepare,
        batch: count((list) => db.batch(list.map((statement) => bound.get(statement)!))),
      }
      await Promise.all([api({ INDEX_DB: counted }, path), api({ INDEX_DB: counted }, path)])
      expect(trips).toBe(2)
      expect(sent.filter((sql) => !/^\s*SELECT/i.test(sql))).toEqual([])
    })

  test("preparing a database again keeps every row and the index keeps running", async () => {
    const sqlite = indexed()
    const db = d1FromSqlite(sqlite)
    const chain = fakeChain()
    chain.seed()
    const run = () => runIndex({ db, rpc: chain.rpc, config, fetchMetadata, pause: async () => {} })
    await run()
    const rows = () =>
      ["v3_meta", "v3_assets", "v3_events", "v3_transfers", "v3_queue"].map((table) =>
        sqlite.query(`SELECT * FROM ${table} ORDER BY 1, 2`).all(),
      )
    const before = rows()
    expect(before[1]).toHaveLength(100)
    sqlite.exec(schema)
    expect(rows()).toEqual(before)
    chain.slot += 10
    expect((await run()).indexedSlot).toBe(chain.slot)
  })

  // What `bun run db:prepare` does, on a SQLite copy: migrations, the columns a database lacks, then the check.
  const prepare = (sqlite: Database) => {
    sqlite.exec(schema)
    for (const table of addedTables) {
      const present = sqlite.query<{ name: string }, []>(
        `SELECT name FROM pragma_table_info('${table}')`,
      )
      for (const sql of missingColumns(
        table,
        present.all().map(({ name }) => name),
      ))
        sqlite.exec(sql)
    }
    sqlite.exec(readFileSync("worker/v3/schema-check.sql", "utf8"))
  }
  const shapes: [string, string[] | null][] = [
    ["an empty database", null],
    ["a current database", []],
    ["a database without metadata_retry_at", ["metadata_retry_at"]],
    ["a database without misses", ["misses"]],
    ["a database from before LUS-111", ["metadata_retry_at", "misses"]],
  ]
  for (const [shape, missing] of shapes)
    test(`${shape} is prepared twice with its rows, and the old and new Worker keep indexing`, async () => {
      const sqlite = new Database(":memory:")
      if (missing) {
        sqlite.exec(schema)
        if (missing.includes("metadata_retry_at"))
          sqlite.exec("ALTER TABLE v3_assets DROP COLUMN metadata_retry_at")
        if (missing.includes("misses")) sqlite.exec("ALTER TABLE v3_queue DROP COLUMN misses")
        sqlite.exec("INSERT INTO v3_meta VALUES ('seed', '42')")
      }
      prepare(sqlite)
      prepare(sqlite)
      if (missing)
        expect(sqlite.query("SELECT value FROM v3_meta WHERE key = 'seed'").get()).toEqual({
          value: "42",
        })
      const db = d1FromSqlite(sqlite)
      const chain = fakeChain()
      chain.seed()
      let t = 1_000_000
      const run = () =>
        runIndex({
          db,
          rpc: chain.rpc,
          config,
          fetchMetadata,
          clock: () => (t += 1000),
          pause: async () => {},
        })
      expect((await run()).indexedSlot).toBe(chain.slot)
      // The Worker before this change ran migrations/0001 itself before every read and run.
      chain.settle(10)
      chain.slot += 10
      sqlite.exec(schema)
      expect((await run()).indexedSlot).toBe(chain.slot)
      sqlite.exec(schema)
      expect(await api({ INDEX_DB: db }, "/inventory?limit=1")).toMatchObject({
        index: { indexedSlot: chain.slot, lastError: null },
        counts: { minted: 100, claimed: 1 },
      })
      chain.slot += 10
      expect((await run()).indexedSlot).toBe(chain.slot)
    })

  test("an unprepared database fails the read and the run instead of answering empty", async () => {
    const db = d1FromSqlite(new Database(":memory:"))
    const chain = fakeChain()
    const failure = (task: Promise<unknown>) => task.catch((error: Error) => error.message)
    expect(
      await failure(handleV3(new Request("http://x/api/v3/inventory"), { INDEX_DB: db }, null)),
    ).toContain("no such table")
    expect(await failure(runIndex({ db, rpc: chain.rpc, config, fetchMetadata }))).toContain(
      "no such table",
    )
    expect(chain.calls).toBe(0)
  })
})

describe("index runs", () => {
  for (const missing of [[], ["metadata_retry_at"], ["misses"], ["metadata_retry_at", "misses"]]) {
    test(`concurrent index writers migrate only missing columns (${missing.join(", ") || "current schema"})`, async () => {
      const sqlite = indexed()
      if (missing.includes("metadata_retry_at"))
        sqlite.exec("ALTER TABLE v3_assets DROP COLUMN metadata_retry_at")
      if (missing.includes("misses")) sqlite.exec("ALTER TABLE v3_queue DROP COLUMN misses")
      sqlite.exec("INSERT INTO v3_meta VALUES ('seed', '42')")
      let alters = 0
      const connection = () => {
        const db = d1FromSqlite(sqlite)
        return {
          ...db,
          prepare: (sql: string) => {
            if (/^ALTER TABLE/i.test(sql)) alters++
            return db.prepare(sql)
          },
        }
      }
      const chain = fakeChain()
      const run = () => runIndex({ db: connection(), rpc: chain.rpc, config, fetchMetadata })
      const results = await Promise.all([run(), run()])
      expect(results.filter((r) => r.skipped)).toHaveLength(1)
      expect(results.find((r) => !r.skipped)?.indexedSlot).toBe(chain.slot)
      expect(await api({ INDEX_DB: connection() }, "/inventory")).toMatchObject({
        index: { seed: 42 },
        counts: { minted: 100 },
      })
      expect(alters).toBe(missing.length)
      sqlite.close()
    })
  }

  test("a failed legacy migration reports its cause before indexing and retries after repair", async () => {
    const sqlite = indexed()
    sqlite.exec("ALTER TABLE v3_queue DROP COLUMN misses")
    const base = d1FromSqlite(sqlite)
    let broken = true
    const db = {
      ...base,
      prepare: (sql: string) =>
        base.prepare(
          broken && /^ALTER TABLE/i.test(sql) ? "SELECT * FROM unavailable_migration" : sql,
        ),
    }
    const chain = fakeChain()
    const run = () => runIndex({ db, rpc: chain.rpc, config, fetchMetadata })
    expect(await run().catch((e: Error) => e.message)).toContain("unavailable_migration")
    expect(chain.calls).toBe(0)
    expect((await api({ INDEX_DB: db }, "/inventory")).index.lastError).toBe(
      "The index could not update. Try again in a moment.",
    )
    broken = false
    expect((await run()).indexedSlot).toBe(chain.slot)
    sqlite.close()
  })
  test("first run indexes 100 assets in escrow, metadata and seed events", async () => {
    const { chain, run, env } = setup()
    chain.seed()
    const r = await run()
    expect(r.indexedSlot).toBe(1000)
    const inv = await api(env, "/inventory?limit=50")
    expect(inv.counts).toEqual({ size: 100, indexed: 100, minted: 100, inEscrow: 100, claimed: 0 })
    expect(inv.pages).toBe(2)
    expect(inv.items[0]).toMatchObject({
      serial: 1,
      owner: addr.pool,
      inEscrow: true,
      metadata: { name: "Coin 01" },
    })
    expect((await api(env, "/assets/1")).history).toEqual([
      expect.objectContaining({ kind: "create", from: null, to: addr.pool }),
    ])
  })
  test("a settle moves the asset out of escrow, with a transfer row and the right previous owner", async () => {
    const { chain, run, env } = setup()
    chain.seed()
    await run()
    const sig = chain.settle(10)
    expect((await api(env, `/tx/${sig}`)).indexed).toBe(false)
    await run()
    const tx = await api(env, `/tx/${sig}`)
    expect(tx.indexed).toBe(true)
    expect(tx.transfers).toEqual([
      {
        asset: addr.assets[9],
        serial: 10,
        from: addr.pool,
        to: buyer,
        kind: "transfer",
        slot: 1010,
      },
    ])
    const inv = await api(env, "/inventory?status=claimed")
    expect(inv.total).toBe(1)
    expect(inv.items[0]).toMatchObject({
      serial: 10,
      owner: buyer,
      inEscrow: false,
      lastSignature: sig,
    })
    expect((await api(env, `/inventory?owner=${buyer}`)).total).toBe(1)
    expect((await api(env, "/inventory?status=escrow")).total).toBe(99)
    expect((await api(env, "/inventory")).index.pool?.pending).toBe(0)
  })
  test("a burned coin has no owner, and its burn is in the history", async () => {
    const { chain, run, env } = setup()
    chain.seed()
    chain.settle(10)
    await run()
    const sig = chain.burn(10)
    chain.settle(11)
    expect(await run()).toMatchObject({ indexedSlot: chain.slot, backlog: 0, historyError: null })

    const inv = await api(env, "/inventory")
    expect(inv.index.lastError).toBe(null)
    expect(inv.counts).toEqual({ size: 100, indexed: 100, minted: 99, inEscrow: 98, claimed: 1 })
    expect(inv.index.pool?.availableSerials).toHaveLength(98)
    expect(inv.index.pool?.availableSerials).not.toContain(10)
    const held = await api(env, `/inventory?owner=${buyer}`)
    expect(held.items.map(({ serial }) => serial)).toEqual([11])

    const { asset, history } = await api(env, "/assets/10")
    expect(asset).toMatchObject({
      minted: false,
      owner: null,
      inEscrow: false,
      name: "Coin #10",
      lastSignature: sig,
    })
    expect(history.map(({ kind, from, to }) => [kind, from, to])).toEqual([
      ["burn", buyer, null],
      ["transfer", addr.pool, buyer],
      ["create", null, addr.pool],
    ])
  })
  test("the coin detail says Burned only once the burn is in the history", async () => {
    const { chain, run, env } = setup()
    const shown = async (serial: number) => {
      const detail = await api(env, `/assets/${serial}`)
      return { ...holder(detail), drawn: wasDrawn(detail) }
    }
    const notMinted = { text: "Not minted", tone: "warn", drawn: false }
    chain.seed()
    chain.accounts.set(11, null)
    await run()
    expect(await shown(10)).toEqual({ text: "In the pool", tone: "ok", drawn: false })
    expect(await shown(11)).toEqual(notMinted)

    chain.settle(10)
    await run()
    const held = { text: "Held by " + short(buyer), tone: "", drawn: true }
    expect(await shown(10)).toEqual(held)

    // The account is read before the transaction that burned it is listed.
    chain.burn(10)
    const burn = chain.txs.pop()!
    await run()
    expect(await shown(10)).toEqual(notMinted)

    chain.txs.push(burn)
    await run()
    expect(await shown(10)).toEqual({ text: "Burned", tone: "", drawn: true })
    expect(await shown(11)).toEqual(notMinted)
  })
  test("both accounts of a burned coin read the same", async () => {
    const { chain, run, env } = setup()
    chain.seed()
    chain.settle(10)
    chain.burn(10)
    await run()
    const { asset } = await api(env, "/assets/10")
    chain.accounts.set(10, collectedAccount)
    chain.settle(11)
    expect(await run()).toMatchObject({ indexedSlot: chain.slot, backlog: 0, historyError: null })
    expect((await api(env, "/assets/10")).asset).toEqual({ ...asset, updatedSlot: chain.slot })
    expect((await api(env, "/assets/11")).asset.owner).toBe(buyer)
  })
  for (const [shape, account] of [
    ["one zero byte of another program", { ...burnedAccount, owner: stranger }],
    ["one byte that is not zero", { ...burnedAccount, data: ["AQ==", "base64"] }],
    ["two zero bytes", { ...burnedAccount, data: ["AAA=", "base64"] }],
    ["no bytes", { ...burnedAccount, data: ["", "base64"] }],
    ["the System Program without bytes", { ...collectedAccount, data: ["", "base64"] }],
  ] satisfies [string, AccountData][])
    test(`an account of ${shape} is not read as a burned coin`, async () => {
      const { chain, run, env } = setup()
      chain.seed()
      chain.settle(10)
      await run()
      const before = await api(env, "/assets/10")
      chain.accounts.set(10, account)
      expect(await run().catch((error: Error) => error)).toMatchObject({
        message: "Not a Core AssetV1 account",
      })
      const after = await api(env, "/assets/10")
      expect(after.asset).toEqual(before.asset)
      expect(after.index.lastError).toBe("The index could not update. Try again in a moment.")
    })
  test("an ECVRF settlement is one arrival of its coin in the history, the API and recent pulls", async () => {
    const { chain, run, env } = setup()
    chain.seed()
    await run()
    const requested = chain.ecvrf.request()
    const settled = chain.ecvrf.settle(10)
    const claimed = chain.ecvrf.claim()
    await run()
    await run()
    const list = await api(env, "/events?limit=50")
    expect(list.items.map(({ signature, kind, ok }) => ({ signature, kind, ok }))).toEqual([
      { signature: claimed.signature, kind: "other", ok: true },
      { signature: settled.signature, kind: "settle", ok: true },
      { signature: requested.signature, kind: "request", ok: true },
      { signature: chain.txs[0].signature, kind: "seed", ok: true },
    ])
    expect(settlements(list)).toEqual([
      { signature: settled.signature, serial: 10, blockTime: settled.json.blockTime! },
    ])
    expect((await api(env, `/tx/${settled.signature}`)).transfers).toEqual([
      {
        asset: addr.assets[9],
        serial: 10,
        from: addr.pool,
        to: buyer,
        kind: "transfer",
        slot: settled.slot,
      },
    ])
    const inventory = await api(env, "/inventory?status=claimed")
    expect(inventory.total).toBe(1)
    expect(inventory.items[0]).toMatchObject({
      serial: 10,
      owner: buyer,
      inEscrow: false,
      lastSignature: settled.signature,
    })
    // The next transfer starts from the winner, and is not another draw.
    const next = chain.transfer(10, stranger, ran(stranger, [log("SettleEcvrf")]))
    await run()
    expect((await api(env, "/assets/10")).history.map(({ from, to }) => [from, to])).toEqual([
      [buyer, stranger],
      [addr.pool, buyer],
      [null, addr.pool],
    ])
    const later = await api(env, "/events?limit=50")
    expect(later.items[0]).toMatchObject({ signature: next.signature, kind: "transfer" })
    expect(settlements(later)).toEqual(settlements(list))
  })
  test("an ECVRF request, refund and claim are recorded but never shown as recent pulls", async () => {
    const { chain, run, env } = setup()
    chain.seed()
    await run()
    chain.ecvrf.request()
    chain.ecvrf.refund()
    chain.ecvrf.claim()
    await run()
    const list = await api(env, "/events?limit=50")
    expect(list.items.map((event) => event.kind)).toEqual(["other", "other", "request", "seed"])
    expect(settlements(list)).toEqual([])
    expect((await api(env, "/inventory")).counts.inEscrow).toBe(100)
  })
  test("a failed ECVRF settlement moves nothing and is not a recent pull", async () => {
    const { chain, run, env } = setup()
    chain.seed()
    await run()
    const failed = chain.ecvrf.settle(10, { fails: true })
    await run()
    const list = await api(env, "/events?limit=50")
    expect(list.items[0]).toMatchObject({
      signature: failed.signature,
      kind: "settle",
      ok: false,
      serials: [10],
    })
    expect(settlements(list)).toEqual([])
    expect((await api(env, `/tx/${failed.signature}`)).transfers).toEqual([])
    expect((await api(env, "/assets/10")).history).toHaveLength(1)
  })
  test("cursors: a second run with nothing new reads no transactions again", async () => {
    const { chain, run } = setup()
    chain.seed()
    await run()
    expect((await run()).events).toBe(0)
  })
  test("one run at a time: a held lease skips the run", async () => {
    const { db, chain, run } = setup()
    chain.seed()
    await run()
    await db
      .prepare(`UPDATE v3_meta SET value = ? WHERE key = 'lease'`)
      .bind(`${Date.now() * 10}:someone-else`)
      .run()
    expect((await run()).skipped).toBe(true)
  })
  test("index status exposes age and errors instead of hiding them", async () => {
    const { chain, run, env } = setup()
    chain.seed()
    await run()
    const before = await api(env, "/inventory")
    chain.rpc.batch = async () => {
      throw new Error("RPC HTTP 503")
    }
    chain.settle(3)
    expect(await run().catch((error: Error) => error)).toMatchObject({
      message: expect.stringContaining("503"),
    })
    const inv = await api(env, "/inventory")
    expect(inv.index.lastError).toBe("The index could not update. Try again in a moment.")
    expect(inv.index.indexedAt).toBe(before.index.indexedAt)
    expect(inv.index.indexedSlot).toBe(before.index.indexedSlot)
    expect(inv.index.lastErrorAt).toBeGreaterThan(inv.index.indexedAt!)
    expect(inv.index.ageMs).toBe(before.index.ageMs)
    expect(inv.counts.inEscrow).toBe(100) // still the last good state, labelled by its slot
  })
  test("state first: owners update even when history reads are rate-limited, and history resumes later", async () => {
    const { chain, run, env } = setup()
    chain.seed()
    await run()
    const sig = chain.settle(7)
    const batch = chain.rpc.batch
    chain.rpc.batch = async (calls) => {
      if (calls[0][0] === "getTransaction") throw new Error("RPC rate limit (429) from x")
      return batch(calls)
    }
    const r = await run()
    expect(r.historyError).toContain("429")
    let inv = await api(env, `/inventory?owner=${buyer}`)
    expect(inv.items.map((i) => i.serial)).toEqual([7]) // owner already current from getMultipleAccounts
    expect(inv.index.historyError).toBe("The index history could not update.")
    expect(inv.index.backlog).toBe(1)
    expect((await api(env, `/tx/${sig}`)).indexed).toBe(false)
    chain.rpc.batch = batch
    await run()
    inv = await api(env, "/inventory")
    expect(inv.index.historyError).toBe(null)
    expect((await api(env, `/tx/${sig}`)).transfers[0]).toMatchObject({
      from: addr.pool,
      to: buyer,
    })
  })
  test("history follows at most a few transactions per run", async () => {
    const { chain, run } = setup()
    chain.seed()
    await run()
    for (const serial of [3, 4, 5, 6, 8, 9]) chain.settle(serial)
    expect((await run()).backlog).toBe(2)
    expect((await run()).backlog).toBe(0)
  })
  test("a regular update reuses a recent snapshot", async () => {
    const { chain, run, env } = setup()
    chain.seed()
    await run()
    const { indexedAt } = (await api(env, "/inventory")).index
    const r = await handleV3(
      new Request("http://x/api/v3/refresh", { method: "POST" }),
      env,
      null,
      indexedAt! + 10_000,
    )
    expect("result" in r.body && r.body.result).toEqual({ skipped: "fresh" })
  })
  test("a capped signature scan resumes next run and never skips older signatures", async () => {
    const { chain, run, db } = setup()
    chain.seed()
    await run()
    chain.noise(650) // more than 3 pages of 200 per run
    const sig = chain.settle(9)
    const requested: unknown[] = []
    const batch = chain.rpc.batch
    chain.rpc.batch = (calls) => {
      for (const [method, [signature]] of calls)
        if (method === "getTransaction") requested.push(signature)
      return batch(calls)
    }
    let r = await run()
    expect(r.scanning).toBe(true)
    expect(r.events).toBe(0) // nothing is processed until the scan has reached the old cursor
    for (let i = 0; i < 200 && (r.scanning || r.backlog); i++) r = await run()
    expect(r).toMatchObject({ scanning: false, backlog: 0 })
    expect(requested).toEqual(chain.txs.slice(1).map(({ signature }) => signature))
    expect((await db.prepare("SELECT COUNT(*) AS n FROM v3_events").first())?.n).toBe(1 + 650 + 1)
    const t = await db
      .prepare("SELECT from_owner, to_owner FROM v3_transfers WHERE signature = ?")
      .bind(sig)
      .first()
    expect(t).toMatchObject({ from_owner: addr.pool, to_owner: buyer })
  })
  test("index runs read their configured program even when RPC mutates the request", async () => {
    for (const programId of [config.programId, config.programId, stranger, config.programId]) {
      const { chain, db } = setup()
      const configured = { programId }
      const expected = await addresses(configured)
      const requested: unknown[] = []
      const batch = chain.rpc.batch
      chain.rpc.batch = (calls) => {
        const [method, [assetIds]] = calls[0]
        if (method === "getMultipleAccounts" && Array.isArray(assetIds)) {
          requested.push(structuredClone(calls))
          assetIds.reverse()
        }
        return batch(calls)
      }
      const history = spyOn(chain.rpc, "call")
      await runIndex({ db, rpc: chain.rpc, config: configured, fetchMetadata })
      expect(requested).toEqual([
        [
          [
            "getMultipleAccounts",
            [expected.assets, { encoding: "base64", commitment: "confirmed" }],
          ],
          ["getAccountInfo", [expected.pool, { encoding: "base64", commitment: "confirmed" }]],
        ],
      ])
      expect(history.mock.calls.map(([, [address]]) => address)).toEqual([
        expected.pool,
        expected.collection,
      ])
      const first = await db.prepare("SELECT id FROM v3_assets WHERE serial = 1").first()
      expect(first?.id).toBe(expected.assets[0])
    }
  })
  test("a transaction the RPC never returns is skipped after a bounded number of runs, not forever", async () => {
    const { chain, run, env } = setup()
    chain.seed()
    await run()
    const lost = chain.settle(4)
    const later = chain.settle(5)
    chain.transfer(4, stranger)
    const batch = chain.rpc.batch
    chain.rpc.batch = async (calls) =>
      calls[0][0] === "getTransaction" && calls[0][1][0] === lost ? [null] : batch(calls)
    for (let i = 0; i < 4; i++) expect((await run()).events).toBe(0) // waits, keeping order
    const r = await run()
    expect(r.historyError).toContain("recorded as unavailable")
    expect((await api(env, `/tx/${later}`)).indexed).toBe(true)
    expect((await api(env, `/tx/${lost}`)).event).toMatchObject({ kind: "unavailable", ok: false })
    expect((await api(env, "/assets/4")).history[0]).toMatchObject({ from: null, to: stranger })
    expect(r.backlog).toBe(0)
  })
  test("a run that lost its lease cannot overwrite the newer run", async () => {
    const { chain, run, env, db } = setup()
    chain.seed()
    await run()
    const { indexedSlot } = (await api(env, "/inventory")).index
    const batch = chain.rpc.batch
    chain.rpc.batch = async (calls) => {
      const out = await batch(calls)
      // Another run takes over while this one is reading chain state.
      if (calls[0][0] === "getMultipleAccounts")
        await db
          .prepare(`UPDATE v3_meta SET value = '99999999999999:other' WHERE key = 'lease'`)
          .run()
      return out
    }
    chain.slot += 50
    expect(await run().catch((error: Error) => error)).toBeInstanceOf(Error)
    expect((await api(env, "/inventory")).index.indexedSlot).toBe(indexedSlot)
  })
  test("failing metadata is retried later and does not block other assets", async () => {
    const db = d1FromSqlite(indexed())
    const chain = fakeChain()
    chain.seed()
    let t = 1_000_000
    const broken = new Set(Array.from({ length: 15 }, (_, i) => i + 1))
    const fetchMetadata = async (uri: string) => {
      const n = Number(uri.match(/(\d+)\.json$/)![1])
      if (broken.has(n)) throw new Error("HTTP 500")
      return { name: "Coin " + n, attributes: [] }
    }
    const run = () =>
      runIndex({
        db,
        rpc: chain.rpc,
        config,
        fetchMetadata,
        clock: () => (t += 1000),
        pause: async () => {},
      })
    await run()
    await run()
    const ok = (
      await db.prepare("SELECT COUNT(*) AS n FROM v3_assets WHERE metadata IS NOT NULL").first()
    )?.n
    expect(ok).toBe(15) // serials 16..30, not the same failing 15 again
    const failed = await db
      .prepare("SELECT metadata_error, metadata_retry_at FROM v3_assets WHERE serial = 1")
      .first()
    expect(failed?.metadata_error).toBe("The asset metadata could not update.")
    expect(failed?.metadata_retry_at).toBeGreaterThan(t - 2000)
  })
  test("rejects bad paging and owner input", async () => {
    const { env } = setup()
    expect(
      await handleV3(new Request("http://x/api/v3/inventory?limit=500"), env, null).catch(
        (error: Error) => error,
      ),
    ).toMatchObject({ message: expect.stringContaining("limit") })
    expect(
      await handleV3(new Request("http://x/api/v3/inventory?owner=nope"), env, null).catch(
        (error: Error) => error,
      ),
    ).toMatchObject({ message: expect.stringContaining("owner") })
  })
})

const fixtureEndpoint = "https://rpc.example/fixture-key"
function withIndexApi(
  verify: (fixture: {
    chain: ReturnType<typeof fakeChain>
    env: () => IndexEnv
    post: (at: number, options?: { delivery?: boolean }) => ReturnType<typeof handleV3>
    run: (at: number) => ReturnType<typeof runIndex>
    fail: () => void
  }) => Promise<void>,
) {
  return async () => {
    const sqlite = indexed()
    const chain = fakeChain()
    const env = () => ({
      INDEX_DB: d1FromSqlite(sqlite),
      V3_PROGRAM_ID: config.programId,
      V3_RPC_URLS: fixtureEndpoint,
      ASSETS: {
        fetch: async (request: Request) => Response.json(await fetchMetadata(request.url)),
      },
    })
    let failing = false
    const preconnect = fetch.preconnect.bind(fetch)
    const rpcFetch = async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(url).toBe(fixtureEndpoint)
      if (typeof init?.body !== "string") throw new Error("Expected an RPC request body")
      const { id, method, params } = JSON.parse(init.body)
      if (failing)
        return Response.json({
          id,
          error: { code: -32603, message: `Fixture from ${fixtureEndpoint}` },
        })
      return Response.json({ id, result: await chain.rpc.call(method, params) })
    }
    const request = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(rpcFetch, { preconnect }),
    )
    const post = (at: number, { delivery = true } = {}) =>
      handleV3(
        new Request(`http://x/api/v3/refresh${delivery ? "?force=1" : ""}`, { method: "POST" }),
        env(),
        null,
        at,
      )
    const run = (at: number) =>
      indexRun(env(), {
        rpc: chain.rpc,
        fetchMetadata,
        clock: () => at,
        pause: async () => {},
        trigger: "scheduled",
      })
    try {
      chain.seed()
      await verify({ chain, env, post, run, fail: () => (failing = true) })
    } finally {
      request.mockRestore()
      sqlite.close()
    }
  }
}

describe("index updates", () => {
  test("history logging reports an unknown check result", async () => {
    const { chain, run } = setup()
    chain.rpc.call = async () => {
      throw new Error("Fixture history failure")
    }
    const warnings = spyOn(console, "warn").mockImplementation(() => {})
    const errors = spyOn(console, "error").mockImplementation(() => {})
    try {
      expect(await run()).toMatchObject({ historyError: "Fixture history failure" })
      expect(warnings.mock.calls).toEqual([
        [expect.objectContaining({ message: "Index history checked", unread: null })],
      ])
    } finally {
      warnings.mockRestore()
      errors.mockRestore()
    }
  })

  const partialFailures = ["history rollback", "history retry", "metadata failure"] as const
  test.each(partialFailures)("current inventory stays available after %s", async (fault) => {
    const sqlite = indexed()
    const db = d1FromSqlite(sqlite)
    const chain = fakeChain()
    if (fault === "history retry") {
      chain.seed()
      const rpcBatch = chain.rpc.batch
      chain.rpc.batch = (calls) =>
        calls[0][0] === "getTransaction" ? Promise.resolve([null]) : rpcBatch(calls)
    }
    const at = 1_000_000
    sqlite.run("INSERT INTO v3_meta (key, value) VALUES ('indexed_at', ?)", [String(at - 1)])
    const batch = db.batch.bind(db)
    let wroteState = false
    let failedHistory = false
    db.batch = async (statements) => {
      if (wroteState && fault === "history rollback" && !failedHistory) {
        failedHistory = true
        return batch([...statements, db.prepare("SELECT json('synthetic history failure')")])
      }
      const results = await batch(statements)
      if (statements.length >= 100) wroteState = true
      return results
    }
    const info = spyOn(console, "info").mockImplementation(() => {})
    const error = spyOn(console, "error").mockImplementation(() => {})
    try {
      const result = await indexRun(
        { INDEX_DB: db, V3_PROGRAM_ID: config.programId },
        {
          rpc: chain.rpc,
          async fetchMetadata(uri) {
            if (fault === "metadata failure") throw new Error("synthetic metadata failure")
            return fetchMetadata(uri)
          },
          clock: () => at,
        },
      )
      expect(result).toMatchObject({ indexedSlot: chain.slot })
      const status = await db
        .prepare(
          "SELECT key, value FROM v3_meta WHERE key IN ('indexed_at', 'last_error', 'history_error')",
        )
        .all()
      expect(
        Object.fromEntries<string | null>(status.results.map(({ key, value }) => [key, value])),
      ).toEqual({
        indexed_at: String(at),
        last_error: null,
        history_error: fault === "history rollback" ? "The index history could not update." : null,
      })
      if (fault === "history rollback") {
        expect(result).toMatchObject({ historyError: expect.any(String) })
        expect(
          await db
            .prepare(
              "SELECT COUNT(*) AS n FROM v3_meta WHERE key = 'scan:pool' OR key = 'cursor:pool'",
            )
            .first(),
        ).toMatchObject({ n: 0 })
      }
      if (fault === "metadata failure") {
        expect(result).toMatchObject({ metadataLoaded: 0 })
        expect(
          await db
            .prepare("SELECT metadata_error, metadata_retry_at FROM v3_assets WHERE serial = 1")
            .first(),
        ).toMatchObject({
          metadata_error: "The asset metadata could not update.",
          metadata_retry_at: at + 600_000,
        })
      }
      if (fault === "history retry") {
        expect(result).toMatchObject({ backlog: 1, historyError: null })
        expect(await db.prepare("SELECT misses FROM v3_queue").first()).toMatchObject({ misses: 1 })
      }
      expect(info).not.toHaveBeenCalled()
    } finally {
      info.mockRestore()
      error.mockRestore()
      sqlite.close()
    }
  })

  test.each([
    "advanced",
    "unchanged",
    "older",
    "initial write",
    "no-op",
    "write exception",
    "lease skip",
    "lease loss",
    "lease loss after write",
    "lease loss at release",
  ] as const)("index state after an update: %s", async (scenario) => {
    const sqlite = indexed()
    const db = d1FromSqlite(sqlite)
    const chain = fakeChain()
    const at = 1_000_000
    const before = scenario === "unchanged" ? at : scenario === "older" ? at + 1 : at - 1
    if (scenario !== "initial write")
      sqlite.run("INSERT INTO v3_meta (key, value) VALUES ('indexed_at', ?)", [String(before)])
    const stealLease = () =>
      sqlite.run("INSERT OR REPLACE INTO v3_meta (key, value) VALUES ('lease', '999999999:other')")
    if (scenario === "lease skip") stealLease()
    if (scenario === "lease loss") {
      const rpcBatch = chain.rpc.batch
      chain.rpc.batch = async (calls) => {
        stealLease()
        return rpcBatch(calls)
      }
    }
    if (scenario === "lease loss at release") {
      const prepare = db.prepare.bind(db)
      db.prepare = (sql) => {
        const statement = prepare(sql)
        if (!sql.startsWith("UPDATE v3_meta SET value = '0:'")) return statement
        return {
          ...statement,
          bind: (...values) => {
            const bound = statement.bind(...values)
            return {
              ...bound,
              run: async () => {
                stealLease()
                return bound.run()
              },
            }
          },
        }
      }
    }
    if (scenario === "no-op" || scenario === "write exception") {
      const raise = scenario === "no-op" ? "IGNORE" : "ABORT, 'synthetic write failure'"
      sqlite.exec(`CREATE TRIGGER fixture_write BEFORE UPDATE ON v3_meta WHEN OLD.key = 'indexed_at'
        BEGIN SELECT RAISE(${raise}); END`)
    }
    if (scenario === "lease loss after write") {
      const batch = db.batch.bind(db)
      db.batch = async (statements) => {
        const results = await batch(statements)
        if (results.length >= 100) stealLease()
        return results
      }
    }
    const info = spyOn(console, "info").mockImplementation(() => {})
    try {
      const run = indexRun(
        { INDEX_DB: db, V3_PROGRAM_ID: config.programId },
        {
          rpc: chain.rpc,
          fetchMetadata,
          clock: () => at,
        },
      )
      if (
        scenario === "write exception" ||
        scenario === "lease loss" ||
        scenario === "lease loss after write"
      ) {
        expect(await run.catch((error: unknown) => error)).toBeInstanceOf(Error)
      } else if (scenario === "lease skip") {
        expect(await run).toMatchObject({ skipped: true })
      } else {
        expect(await run).toMatchObject({ indexedSlot: chain.slot })
      }
      const preserved = ["no-op", "write exception", "lease skip", "lease loss"].includes(scenario)
      expect(
        await db.prepare("SELECT value FROM v3_meta WHERE key = 'indexed_at'").first(),
      ).toMatchObject({ value: String(preserved ? before : at) })
      expect(info).not.toHaveBeenCalled()
    } finally {
      info.mockRestore()
      sqlite.close()
    }
  })

  test(
    "an unusable service keeps the last inventory and a later refresh can recover",
    withIndexApi(async ({ env, post }) => {
      const at = Date.now()
      expect((await post(at)).status).toBe(200)
      const before = await api(env(), "/inventory", at)
      const unavailable = { ...env(), V3_RPC_URLS: "http://unused.example" }
      const log = spyOn(console, "error").mockImplementation(() => {})
      const request = spyOn(globalThis, "fetch")
      request.mockClear()
      try {
        const refresh = new Request("https://site.example/api/v3/refresh", { method: "POST" })
        const failedAt = at + 60_000
        expect(await handleV3(refresh, unavailable, null, failedAt)).toMatchObject({
          status: 502,
          body: { code: "upstream" },
        })
        expect(request).not.toHaveBeenCalled()
        const after = await api(env(), "/inventory", failedAt)
        expect(after.items).toEqual(before.items)
        expect(after.index).toMatchObject({
          indexedAt: before.index.indexedAt,
          lastErrorAt: failedAt,
        })

        const recoveredAt = failedAt + 60_000
        expect((await post(recoveredAt)).status).toBe(200)
        expect((await api(env(), "/inventory", recoveredAt)).index).toMatchObject({
          indexedAt: recoveredAt,
          lastError: null,
        })
      } finally {
        log.mockRestore()
      }
    }),
  )

  test(
    "adjacent requests share a snapshot and the next update runs when due",
    withIndexApi(async ({ post, chain }) => {
      const at = Date.now()
      expect(await post(at)).toMatchObject({
        status: 200,
        body: { result: { indexedSlot: chain.slot } },
      })
      const calls = chain.calls
      expect(await post(at + 9_999)).toMatchObject({
        status: 200,
        body: { result: { skipped: "fresh", retryAfterMs: 1 } },
      })
      expect(chain.calls).toBe(calls)
      expect(await post(at + 10_000)).toMatchObject({
        status: 200,
        body: { result: { indexedSlot: chain.slot } },
      })
      expect(chain.calls).toBeGreaterThan(calls)
    }),
  )

  test(
    "concurrent requests share one update",
    withIndexApi(async ({ post, chain }) => {
      const at = Date.now()
      const call = chain.rpc.call.bind(chain.rpc)
      let ownershipReads = 0
      chain.rpc.call = (method, params) => {
        if (method === "getMultipleAccounts") ownershipReads++
        return call(method, params)
      }
      const results = await Promise.all([post(at), post(at)])
      expect(results.map(({ status }) => status)).toEqual([200, 200])
      expect(results.filter(({ body }) => "result" in body && body.result.skipped)).toHaveLength(1)
      expect(ownershipReads).toBe(1)
    }),
  )

  test(
    "a purchase update follows a running scheduled update",
    withIndexApi(async ({ post, run, chain }) => {
      const started = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const batch = chain.rpc.batch.bind(chain.rpc)
      chain.rpc.batch = async (calls) => {
        started.resolve()
        await release.promise
        return batch(calls)
      }
      const at = Date.now()
      const scheduled = run(at)
      try {
        await started.promise
        expect(await post(at + 100)).toMatchObject({
          status: 200,
          body: { result: { skipped: true, retryAfterMs: 1000 } },
        })
      } finally {
        release.resolve()
        await scheduled
      }
      chain.settle(10)
      expect(await post(at + 1100)).toMatchObject({
        status: 200,
        body: { result: { indexedSlot: chain.slot } },
      })
    }),
  )

  test(
    "history logs identify completed index updates",
    withIndexApi(async ({ post, run }) => {
      const log = spyOn(console, "log").mockImplementation(() => {})
      try {
        const at = Date.now()
        await run(at)
        await post(at + 100)
        expect(await post(at + 200)).toMatchObject({ body: { result: { skipped: "fresh" } } })
        expect(log.mock.calls).toEqual([
          [
            expect.objectContaining({
              message: "Index history checked",
              startedAt: at,
              trigger: "scheduled",
            }),
          ],
          [
            expect.objectContaining({
              message: "Index history checked",
              startedAt: at + 100,
              trigger: "refresh",
            }),
          ],
        ])
      } finally {
        log.mockRestore()
      }
    }),
  )

  for (const previous of ["none", "scheduled", "regular"]) {
    test(
      `a delivered coin appears in the lists${previous === "none" ? "" : ` after a ${previous} update`}`,
      withIndexApi(async ({ env, post, run, chain }) => {
        const at = Date.now()
        if (previous === "scheduled") await run(at)
        if (previous === "regular") await post(at, { delivery: false })
        if (previous !== "none") {
          expect((await api(env(), "/inventory", at + 100)).counts.inEscrow).toBe(100)
        }
        const sig = chain.settle(10)
        const updateAt = at + 100
        expect(await post(updateAt)).toMatchObject({
          status: 200,
          body: { result: { indexedSlot: chain.slot } },
        })
        expect((await api(env(), "/inventory", updateAt)).counts.inEscrow).toBe(99)
        expect((await api(env(), `/tx/${sig}`, updateAt)).indexed).toBe(true)
      }),
    )
  }

  test(
    "without V3_RPC_URLS nothing is asked, and the last stock stays with a failed update",
    withIndexApi(async ({ env, post, chain }) => {
      // The update that a local read starts runs at the current time.
      const at = Date.now() - 200_000
      await post(at)
      const before = await api(env(), "/inventory", at)
      const { V3_RPC_URLS: _, ...unset } = env()
      const calls = chain.calls
      const log = spyOn(console, "error").mockImplementation(() => {})
      try {
        const tasks: Promise<unknown>[] = []
        const read = (now: number) =>
          handleV3(
            new Request("http://localhost/api/v3/inventory"),
            unset,
            { local: true, waitUntil: (task) => void tasks.push(task) },
            now,
          )
        // A local server updates on a stale read, production on its cron. Both go through the same run.
        await read(at + 200_000)
        expect(tasks).toHaveLength(1)
        await Promise.all(tasks)
        expect(
          await indexRun(unset, { clock: () => at + 300_000 }).catch(
            (error: Error) => error.message,
          ),
        ).toContain("V3_RPC_URLS")

        const after = await api(unset, "/inventory", at + 300_000)
        expect(chain.calls).toBe(calls)
        expect(after.items).toEqual(before.items)
        expect(after.index).toMatchObject({
          indexedAt: before.index.indexedAt,
          ageMs: 300_000,
          lastError: "The index could not update. Try again in a moment.",
          lastErrorAt: at + 300_000,
        })
        expect(JSON.stringify(after)).not.toMatch(/RPC|\.env/)
        // The server's log says what to set.
        expect(log.mock.calls).toEqual([
          [
            "Index update failed",
            "local update",
            expect.stringContaining("V3_RPC_URLS is not set"),
          ],
        ])
      } finally {
        log.mockRestore()
      }
    }),
  )

  test(
    "an unavailable update has a stable answer and a later update can start",
    withIndexApi(async ({ post, env, fail, chain }) => {
      const at = Date.now()
      const log = spyOn(console, "error").mockImplementation(() => {})
      try {
        fail()
        const failure = {
          status: 502,
          body: { error: "The index could not update. Try again in a moment.", code: "upstream" },
        }
        const calls = () => log.mock.calls.length
        expect(await post(at)).toEqual(failure)
        expect(log.mock.calls).toEqual([
          ["Index update failed", "refresh", "Endpoint 1: RPC -32603"],
        ])
        const inventory = await api(env(), "/inventory", at)
        expect(inventory.index.indexedAt).toBeNull()
        expect(inventory.index.lastError).toBe(failure.body.error)
        expect(await post(at + 9_999)).toMatchObject({
          status: 200,
          body: { result: { skipped: "fresh", retryAfterMs: 1 } },
        })
        expect(await post(at + 44_999, { delivery: false })).toMatchObject({
          status: 200,
          body: { result: { skipped: "fresh" } },
        })
        expect(chain.calls).toBe(0)
        expect(calls()).toBe(1)
        expect(await post(at + 45_000, { delivery: false })).toEqual(failure)
        expect(calls()).toBe(2)
      } finally {
        log.mockRestore()
      }
    }),
  )
})

describe("purchase delivery", () => {
  async function openIndexClient() {
    const location = Object.getOwnPropertyDescriptor(globalThis, "location")
    Object.defineProperty(globalThis, "location", {
      configurable: true,
      value: new URL("http://localhost/"),
    })
    try {
      return await import("../src/v3/api")
    } finally {
      if (location) Object.defineProperty(globalThis, "location", location)
      else Reflect.deleteProperty(globalThis, "location")
    }
  }

  test("follows an update that is already in progress", async () => {
    const { refreshAfterDraw } = await openIndexClient()
    const request = spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ result: { skipped: true } }))
      .mockResolvedValueOnce(Response.json({ result: { indexedSlot: 1010 } }))
    const firstSnapshot = Promise.withResolvers<void>()
    jest.useFakeTimers()
    try {
      const finished = refreshAfterDraw(new AbortController().signal, firstSnapshot.resolve)
      await firstSnapshot.promise
      jest.advanceTimersByTime(999)
      expect(request).toHaveBeenCalledTimes(1)
      jest.advanceTimersByTime(1)
      await finished
      expect(request).toHaveBeenCalledTimes(2)
    } finally {
      jest.useRealTimers()
      request.mockRestore()
    }
  })

  for (const leave of [false, true]) {
    test(
      leave
        ? "leaving the page stops a pending update"
        : "reads the lists once more when the update wait ends",
      async () => {
        const { events, inventory, refreshAfterDraw } = await openIndexClient()
        const reply = Promise.withResolvers<Response>()
        const firstSnapshot = Promise.withResolvers<void>()
        const request = spyOn(globalThis, "fetch")
          .mockReturnValueOnce(reply.promise)
          .mockResolvedValueOnce(Response.json({}))
          .mockResolvedValueOnce(Response.json({}))
          .mockResolvedValueOnce(Response.json({}))
          .mockResolvedValueOnce(Response.json({}))
        const lifetime = new AbortController()
        const snapshots: Promise<unknown>[] = []
        jest.useFakeTimers()
        try {
          const finished = refreshAfterDraw(lifetime.signal, () => {
            snapshots.push(Promise.all([inventory(), events()]))
            firstSnapshot.resolve()
          })
          jest.advanceTimersByTime(27_000)
          reply.resolve(Response.json({ result: { skipped: "fresh", retryAfterMs: 10_000 } }))
          await firstSnapshot.promise
          expect(snapshots).toHaveLength(1)
          await Promise.all(snapshots)
          if (leave) lifetime.abort()
          else jest.advanceTimersByTime(3000)
          await finished
          await Promise.all(snapshots)
          jest.advanceTimersByTime(10_000)
          expect(snapshots).toHaveLength(leave ? 1 : 2)
          const paths = request.mock.calls.map(([path]) =>
            typeof path === "string" ? path.split("?")[0] : null,
          )
          const lists = ["/api/v3/inventory", "/api/v3/events"]
          expect(paths).toEqual(["/api/v3/refresh", ...lists, ...(leave ? [] : lists)])
        } finally {
          jest.useRealTimers()
          request.mockRestore()
        }
      },
    )
  }

  test("the update deadline ends a pending read and reloads the lists", async () => {
    const { refreshAfterDraw } = await openIndexClient()
    const reply = Promise.withResolvers<Response>()
    const request = spyOn(globalThis, "fetch").mockReturnValueOnce(reply.promise)
    let reads = 0
    jest.useFakeTimers()
    try {
      const result = refreshAfterDraw(new AbortController().signal, () => reads++).catch(() => {})
      const signal = request.mock.calls[0][1]?.signal
      signal?.addEventListener("abort", () => reply.reject(signal.reason), { once: true })
      jest.advanceTimersByTime(30_000)
      expect(signal?.aborted).toBe(true)
      await result
      expect(reads).toBe(1)
      expect(request).toHaveBeenCalledTimes(1)
    } finally {
      jest.useRealTimers()
      request.mockRestore()
    }
  })
})

describe("RPC client", () => {
  const reply = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
  for (const [kind, response] of [
    ["null body", () => reply(200, null)],
    ["missing result and error", () => reply(200, {})],
    ["array", () => reply(200, [{ result: 42 }])],
    ["malformed error", () => reply(200, { error: { code: "429" } })],
    [
      "both result and error",
      () => reply(200, { result: null, error: { code: 429, message: "limited" } }),
    ],
    ["invalid JSON", () => new Response("invalid upstream payload")],
  ] as const) {
    test(`${kind} and a refused fallback produce two attempts and no backoff`, async () => {
      const calls: string[] = [],
        waits: number[] = []
      const rpc = rpcClient(
        ["https://a.example", "https://b.example"],
        async (url) => {
          const first = new URL(url).hostname === "a.example"
          calls.push(first ? "A" : "B")
          return first ? response() : reply(403, {})
        },
        async (ms) => {
          waits.push(ms)
        },
      )
      const error = await rpc.call("getSlot", []).catch((cause: Error) => cause.message)
      expect(calls).toEqual(["A", "B"])
      expect(waits).toEqual([])
      expect(error).toMatch(/endpoint 1: invalid rpc response/i)
      expect(error).toContain("403")
      expect(error).not.toMatch(/429|https?:\/\/|upstream payload/)
    })
  }
  test("a null transaction result succeeds on the first provider", async () => {
    let calls = 0
    const waits: number[] = []
    const rpc = rpcClient(
      ["https://a.example", "https://b.example"],
      async () => {
        calls++
        return reply(200, { jsonrpc: "2.0", id: 1, result: null })
      },
      async (ms) => {
        waits.push(ms)
      },
    )
    expect(await rpc.call("getTransaction", [])).toBeNull()
    expect(calls).toBe(1)
    expect(waits).toEqual([])
  })
  for (const [label, limited] of [
    ["HTTP", () => reply(429, {})],
    ["JSON-RPC", () => reply(200, { error: { code: -32429, message: "limited" } })],
  ] as const) {
    test(`${label} rate limit tries a healthy fallback before waiting`, async () => {
      const seen: string[] = [],
        waits: number[] = []
      const rpc = rpcClient(
        ["https://first.example", "https://second.example"],
        async (url) => {
          seen.push(new URL(url).hostname)
          return url.includes("first") ? limited() : reply(200, { result: seen.length })
        },
        async (ms) => {
          waits.push(ms)
        },
      )
      expect(await rpc.call("getSlot", [])).toBe(2)
      expect(await rpc.call("getSlot", [])).toBe(3)
      expect(waits).toEqual([])
      expect(seen).toEqual(["first.example", "second.example", "second.example"])
    })
  }
  for (const status of ["HTTP", "JSON-RPC"] as const)
    test(`a refused fallback is tried once while the ${status} rate-limited provider recovers`, async () => {
      const seen: string[] = [],
        waits: number[] = []
      const rpc = rpcClient(
        ["https://limited.example", "https://refused.example"],
        async (url) => {
          seen.push(new URL(url).hostname)
          if (url.includes("refused")) return reply(403, {})
          if (waits.length === 2) return reply(200, { result: 42 })
          return status === "HTTP"
            ? reply(429, {})
            : reply(200, { error: { code: 429, message: "limited" } })
        },
        async (ms) => {
          waits.push(ms)
        },
      )
      expect(await rpc.call("getSlot", [])).toBe(42)
      expect(seen).toEqual([
        "limited.example",
        "refused.example",
        "limited.example",
        "limited.example",
      ])
      expect(waits).toEqual([2000, 4000])
    })
  test("sends a QuickNode URL token in the header and leaves the public fallback unauthenticated", async () => {
    const seen: Array<{
      url: string
      token: string | null
      redirect: RequestRedirect | undefined
    }> = []
    const quickNode = "https://example.solana-devnet.quiknode.pro"
    const fallback = "https://public.example"
    let quickNodeCalls = 0
    const fetch = async (url: string, init: RequestInit) => {
      const token = new Headers(init.headers).get("x-token")
      seen.push({ url, token, redirect: init.redirect })
      if (url === `${quickNode}/` && token === "dummy-token" && ++quickNodeCalls === 1)
        return reply(200, { jsonrpc: "2.0", id: 1, result: 41 })
      return url === fallback ? reply(200, { jsonrpc: "2.0", id: 1, result: 42 }) : reply(503, {})
    }
    const rpc = rpcClient(`${quickNode}/dummy-token/,${fallback}`, fetch)
    expect(await rpc.call("getSlot", [])).toBe(41)
    expect(await rpc.call("getSlot", [])).toBe(42)
    expect(seen).toEqual([
      { url: `${quickNode}/`, token: "dummy-token", redirect: "error" },
      { url: `${quickNode}/`, token: "dummy-token", redirect: "error" },
      { url: fallback, token: null, redirect: "error" },
    ])
  })
  test("tries the next URL when the first RPC returns a redirect", async () => {
    const first = "https://first.example"
    const fallback = "https://second.example"
    const seen: string[] = []
    const fetch = async (url: string, init: RequestInit) => {
      seen.push(url)
      if (url === first && init.redirect === "error") throw new TypeError("Unexpected redirect")
      return reply(200, { result: url === fallback ? 42 : 41 })
    }
    expect(await rpcClient([first, fallback], fetch).call("getSlot", [])).toBe(42)
    expect(seen).toEqual([first, fallback])
  })
  test("fails over to the next URL on a retryable JSON-RPC error in an HTTP 200 reply", async () => {
    const seen: string[] = []
    const fetch = async (url: string) => {
      seen.push(new URL(url).host)
      return url.includes("first")
        ? reply(200, { jsonrpc: "2.0", id: 1, error: { code: -32603, message: "internal" } })
        : reply(200, { jsonrpc: "2.0", id: 1, result: 42 })
    }
    expect(
      await rpcClient("https://first.example,https://second.example", fetch, async () => {}).call(
        "getSlot",
        [],
      ),
    ).toBe(42)
    expect(seen).toEqual(["first.example", "second.example"])
  })
  test("a non-retryable JSON-RPC error is returned as an error, not failed over", async () => {
    const fetch = async () =>
      reply(200, { jsonrpc: "2.0", id: 1, error: { code: -32602, message: "invalid params" } })
    expect(
      await rpcClient("https://a.example,https://b.example", fetch, async () => {})
        .call("getSlot", [])
        .catch((error: Error) => error),
    ).toMatchObject({ message: expect.stringContaining("-32602") })
  })
})
