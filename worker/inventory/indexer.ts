import type {
  AccountData,
  Binding,
  ChainTransaction,
  IndexDb,
  Rpc,
  RpcCall,
  Statement,
} from "./types"
type Reply = { result?: unknown; error?: { code: number; message: string } }
type RpcRequest = { jsonrpc: string; id: number; method: string; params: unknown[] }
type Signatures = { signature: string; slot: number }[]
type ContextValue<T> = { context: { slot: number }; value: T }
export function confirmedPool(account: AccountData | null, programId: string) {
  if (!account || account.owner !== programId) throw new Error("Inventory pool unavailable")
  return decodePool(fromBase64(account.data[0]))
}
export async function verifyIndexerPool(config: { rpc: string; programId: string }) {
  const { pool } = await addresses(config)
  const result = (await rpcClient(config.rpc).call("getAccountInfo", [
    pool,
    { encoding: "base64", commitment: "confirmed" },
  ])) as ContextValue<AccountData | null>
  confirmedPool(result.value, config.programId)
}
type IndexOptions = {
  db: IndexDb
  rpc: Rpc
  config: { programId: string }
  fetchMetadata: (uri: string) => Promise<unknown>
  clock?: () => number
  owner?: string
  pause?: (ms: number) => Promise<void>
}
const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e))
// Demo Collection index: an event-backed, persistent index of the 100 pre-minted Core assets, kept in D1.
//
// Each run (cron every minute, or POST /api/refresh):
//   1. reads all 100 asset accounts in one getMultipleAccounts call, plus the pool, and commits that on its own, so
//      current ownership and escrow availability equal chain state at `indexed_slot` even when history lags;
//   2. discovers new signatures for the pool (requests, settlements) and the collection (seeding and every transfer
//      of a collection asset) into a persisted queue. A scan capped by page limits saves where it stopped and
//      continues next run, so no signature between the saved cursor and the chain head is ever skipped;
//   3. once every scan is complete, processes the queue oldest first, at most TX_PER_RUN transactions per run, as
//      events plus one transfer row per Core transfer, with the previous owner taken from the transfer history;
//   4. loads off-chain metadata for a few assets per run; failures are retried later without blocking others.
// Every write batch starts with a lease fence: a run that lost its lease cannot overwrite a newer run's state.
// Readers get the index slot, its age, the history backlog and errors, so lag is visible instead of hidden.
import { address, getProgramDerivedAddress } from "@solana/addresses"

import {
  availableSerials,
  decodeAsset,
  decodePool,
  eventKind,
  fromBase64,
  readTransaction,
} from "./decode.ts"

export const SIZE = 100
const LEASE_MS = 120_000
const SIGNATURE_PAGE = 200
const SCAN_PAGES_PER_RUN = 3
const TX_PER_RUN = 4
// getTransaction may return null for a while (not yet visible at the commitment). After this many runs the
// signature is recorded as unavailable and skipped, so one missing transaction cannot stall later history.
const MAX_MISSES = 5
const RPC_TIMEOUT_MS = 10_000
const TX_PAUSE_MS = 1000
const METADATA_PER_RUN = 15
const METADATA_RETRY_MS = 10 * 60_000

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS inventory_meta (key TEXT PRIMARY KEY, value TEXT)`,
  `CREATE TABLE IF NOT EXISTS inventory_assets (serial INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, minted INTEGER NOT NULL DEFAULT 0,
     owner TEXT, in_escrow INTEGER NOT NULL DEFAULT 0, name TEXT, uri TEXT, collection TEXT, metadata TEXT, metadata_uri TEXT,
     metadata_error TEXT, updated_slot INTEGER, last_signature TEXT, metadata_retry_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS inventory_assets_owner ON inventory_assets (owner)`,
  `CREATE TABLE IF NOT EXISTS inventory_events (signature TEXT PRIMARY KEY, slot INTEGER NOT NULL, block_time INTEGER, ok INTEGER NOT NULL,
     kind TEXT NOT NULL, assets TEXT NOT NULL DEFAULT '[]', indexed_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS inventory_events_slot ON inventory_events (slot DESC)`,
  `CREATE TABLE IF NOT EXISTS inventory_transfers (signature TEXT NOT NULL, asset TEXT NOT NULL, serial INTEGER NOT NULL, from_owner TEXT,
     to_owner TEXT, kind TEXT NOT NULL, slot INTEGER NOT NULL, block_time INTEGER, PRIMARY KEY (signature, asset))`,
  `CREATE INDEX IF NOT EXISTS inventory_transfers_asset ON inventory_transfers (asset, slot DESC)`,
  `CREATE TABLE IF NOT EXISTS inventory_queue (signature TEXT PRIMARY KEY, slot INTEGER NOT NULL, address TEXT NOT NULL, misses INTEGER NOT NULL DEFAULT 0)`,
]
// Columns added after the first deployment; ALTER fails harmlessly once the column exists.
const MIGRATIONS = [
  `ALTER TABLE inventory_assets ADD COLUMN metadata_retry_at INTEGER`,
  `ALTER TABLE inventory_queue ADD COLUMN misses INTEGER NOT NULL DEFAULT 0`,
]

export async function addresses(config: { programId: string }) {
  const programAddress = address(config.programId)
  const pda = async (...seeds: (string | Uint8Array)[]): Promise<string> =>
    (await getProgramDerivedAddress({ programAddress, seeds }))[0]
  const [pool, collection, ...assets] = await Promise.all([
    pda("pool"),
    pda("collection"),
    ...Array.from({ length: SIZE }, (_, i) => pda("coin", Uint8Array.of(i + 1))),
  ])
  return {
    program: config.programId,
    pool,
    collection,
    assets,
    serialOf: new Map(assets.map((a, i) => [a, i + 1])),
  }
}

const limited = (reply: Reply | Reply[]) =>
  [reply].flat().some((r) => [429, -32429, -32029].includes(r?.error?.code ?? 0))
// JSON-RPC errors that mean "this node cannot answer now" (internal error, unhealthy or behind): try the next URL.
const RETRYABLE = new Set([-32603, -32005, -32004, -32014, -32016])

// Public Devnet RPC rate-limits per method; a 429 (HTTP or per call) is retried with backoff.
// Several URLs fail over in order: some public endpoints refuse requests from Cloudflare Workers (HTTP 403).
export function rpcClient(
  urls: string | string[],
  doFetch: (url: string, init: RequestInit) => Promise<Response> = fetch,
  wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
) {
  const list = [urls]
    .flat()
    .flatMap((u) => String(u).split(","))
    .map((u) => u.trim())
    .filter(Boolean)
  let id = 0,
    current = 0
  const sendTo = async (url: string, body: RpcRequest) => {
    const endpoint = URL.parse(url)
    if (!endpoint) throw new Error("Invalid RPC URL")
    const headers = new Headers({ "content-type": "application/json" })
    let redirect: RequestRedirect | undefined
    if (endpoint.hostname.replace(/\.$/, "").endsWith(".quiknode.pro")) {
      const token = /^\/([^/]+)\/?$/.exec(endpoint.pathname)?.[1]
      if (
        endpoint.protocol !== "https:" ||
        endpoint.username ||
        endpoint.password ||
        endpoint.search ||
        endpoint.hash ||
        (endpoint.pathname !== "/" && !token)
      )
        throw new Error("Unsupported QuickNode RPC URL format")
      if (token) {
        try {
          headers.set("x-token", decodeURIComponent(token))
        } catch {
          throw new Error("Invalid QuickNode RPC token")
        }
        endpoint.pathname = "/"
        redirect = "manual"
      }
    }
    for (let attempt = 0; ; attempt++) {
      // A hung request would hold the run (and its lease) until the platform kills it; give up after RPC_TIMEOUT_MS.
      const response = await doFetch(endpoint.href, {
        method: "POST",
        headers,
        redirect,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
      }).catch((error) => {
        throw new Error(
          `RPC ${error.name === "TimeoutError" ? "timeout" : "network error"} from ${endpoint.host}`,
        )
      })
      // Provider response bodies can echo a credential or request URL, including in JSON parser errors.
      const reply = response.ok
        ? await response.json().catch(() => {
            throw new Error(`Invalid RPC response from ${endpoint.host}`)
          })
        : null
      if (!response.ok && response.status !== 429)
        throw new Error(`RPC HTTP ${response.status} from ${endpoint.host}`)
      if (redirect && reply?.error) reply.error.message = "Keyed RPC request failed"
      const failed = [reply].flat().find((r) => RETRYABLE.has(r?.error?.code ?? 0))
      if (failed)
        throw new Error(`RPC ${failed.error!.code} from ${endpoint.host}: ${failed.error!.message}`)
      if (reply && !limited(reply)) return reply
      if (attempt === 2) throw new Error(`RPC rate limit (429) from ${endpoint.host}`)
      await wait(2000 * 2 ** attempt)
    }
  }
  const send = async (body: RpcRequest) => {
    const errors = []
    for (let n = 0; n < list.length; n++) {
      const i = (current + n) % list.length
      try {
        const reply = await sendTo(list[i], body)
        current = i
        return reply
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error))
      }
    }
    throw new Error(errors.join("; "))
  }
  const unwrap = (reply: Reply) => {
    if (reply.error) throw new Error(`RPC ${reply.error.code}: ${reply.error.message}`)
    return reply.result
  }
  return {
    call: async (method: string, params: unknown[]) =>
      unwrap(await send({ jsonrpc: "2.0", id: ++id, method, params })),
    // Sequential single calls: several keyless endpoints reject JSON-RPC batches.
    batch: async (calls: RpcCall[]) => {
      const out = []
      for (const [i, [method, params]] of calls.entries()) {
        if (i) await wait(400)
        out.push(unwrap(await send({ jsonrpc: "2.0", id: ++id, method, params })))
      }
      return out
    },
  }
}

const now = () => Date.now()
async function meta(db: IndexDb, key: string) {
  return (
    (await db.prepare("SELECT value FROM inventory_meta WHERE key = ?").bind(key).first())?.value ??
    null
  )
}
const setMeta = (db: IndexDb, key: string, value: Binding) =>
  db
    .prepare(
      "INSERT INTO inventory_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(key, value == null ? null : String(value))

const migrated = new WeakSet()
export async function ensureSchema(db: IndexDb) {
  await db.batch(SCHEMA.map((sql) => db.prepare(sql)))
  if (migrated.has(db)) return
  for (const sql of MIGRATIONS)
    await db
      .prepare(sql)
      .run()
      .catch(() => {})
  migrated.add(db)
}

// Aborts the whole batch (one transaction) unless this run still holds the lease it took: json() on invalid text
// raises an error inside the transaction, so nothing in the batch is written.
const fence = (db: IndexDb, lease: string) =>
  db
    .prepare(
      `SELECT CASE WHEN EXISTS (SELECT 1 FROM inventory_meta WHERE key = 'lease' AND value = ?) THEN 1 ELSE json('lease lost') END`,
    )
    .bind(lease)
const fenced = (db: IndexDb, lease: string, statements: Statement[]) =>
  db.batch([fence(db, lease), ...statements])

// One run at a time across isolates: a lease row in D1, taken with a conditional upsert.
async function takeLease(db: IndexDb, owner: string, at: number) {
  const lease = `${at + LEASE_MS}:${owner}`
  await db
    .prepare(`INSERT INTO inventory_meta (key, value) VALUES ('lease', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value
    WHERE CAST(substr(inventory_meta.value, 1, instr(inventory_meta.value, ':') - 1) AS INTEGER) < ?`)
    .bind(lease, at)
    .run()
  return (await meta(db, "lease")) === lease ? lease : null
}

// Discovers signatures newer than the address's cursor into inventory_queue, newest page first. A scan that hits the page
// cap stores where it stopped (`scan:`) and the newest signature it saw (`head:`); the next run continues backward
// from there, and the cursor moves to that newest signature only once the scan has reached the old cursor.
async function discover(db: IndexDb, rpc: Rpc, name: string, address: string) {
  const [cursor, scanFrom, scanHead] = await Promise.all(
    ["cursor:", "scan:", "head:"].map((k) => meta(db, k + name)),
  )
  const found = []
  let before = scanFrom,
    complete = false
  for (let page = 0; page < SCAN_PAGES_PER_RUN; page++) {
    const batch = (await rpc.call("getSignaturesForAddress", [
      address,
      {
        limit: SIGNATURE_PAGE,
        commitment: "confirmed",
        ...(cursor ? { until: cursor } : {}),
        ...(before ? { before } : {}),
      },
    ])) as Signatures
    found.push(...batch)
    if (batch.length < SIGNATURE_PAGE) {
      complete = true
      break
    }
    before = batch[batch.length - 1].signature
  }
  const newest = scanHead ?? found[0]?.signature ?? null
  const writes = found.map((s) =>
    db
      .prepare("INSERT OR IGNORE INTO inventory_queue (signature, slot, address) VALUES (?, ?, ?)")
      .bind(s.signature, s.slot, name),
  )
  if (complete)
    writes.push(
      ...(newest ? [setMeta(db, "cursor:" + name, newest)] : []),
      setMeta(db, "scan:" + name, null),
      setMeta(db, "head:" + name, null),
    )
  else writes.push(setMeta(db, "scan:" + name, before), setMeta(db, "head:" + name, newest))
  return { writes, complete }
}

export async function runIndex({
  db,
  rpc,
  config,
  fetchMetadata,
  clock = now,
  owner = crypto.randomUUID(),
  pause = (ms) => new Promise<void>((r) => setTimeout(r, ms)),
}: IndexOptions) {
  const at = clock()
  await ensureSchema(db)
  const lease = await takeLease(db, owner, at)
  if (!lease) return { skipped: true }
  const addr = await addresses(config)
  const release = () =>
    db
      .prepare(`UPDATE inventory_meta SET value = '0:' WHERE key = 'lease' AND value = ?`)
      .bind(lease)
      .run()
  try {
    // 1. State first: current owner of all 100 assets in one getMultipleAccounts call, plus the pool.
    const [assets, pool] = (await rpc.batch([
      ["getMultipleAccounts", [addr.assets, { encoding: "base64", commitment: "confirmed" }]],
      ["getAccountInfo", [addr.pool, { encoding: "base64", commitment: "confirmed" }]],
    ])) as [ContextValue<(AccountData | null)[]>, ContextValue<AccountData | null>]
    const stateSlot = assets.context.slot
    const state = []
    assets.value.forEach((account, i) => {
      const id = addr.assets[i],
        serial = i + 1
      if (!account) {
        state.push(
          db
            .prepare(`INSERT INTO inventory_assets (serial, id, minted, owner, in_escrow, updated_slot) VALUES (?, ?, 0, NULL, 0, ?)
          ON CONFLICT(serial) DO UPDATE SET minted = 0, owner = NULL, in_escrow = 0, updated_slot = excluded.updated_slot`)
            .bind(serial, id, stateSlot),
        )
        return
      }
      const asset = decodeAsset(fromBase64(account.data[0]))
      state.push(
        db
          .prepare(`INSERT INTO inventory_assets (serial, id, minted, owner, in_escrow, name, uri, collection, updated_slot) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(serial) DO UPDATE SET minted = 1, owner = excluded.owner, in_escrow = excluded.in_escrow, name = excluded.name,
        uri = excluded.uri, collection = excluded.collection, updated_slot = excluded.updated_slot`)
          .bind(
            serial,
            id,
            asset.owner,
            asset.owner === addr.pool ? 1 : 0,
            asset.name,
            asset.uri,
            asset.authority.type === "collection" ? asset.authority.address : null,
            stateSlot,
          ),
      )
    })
    const poolState = confirmedPool(pool.value, config.programId)
    state.push(
      setMeta(
        db,
        "pool",
        poolState
          ? JSON.stringify({
              ...poolState,
              available: poolState.available.toString(),
              availableSerials: availableSerials(poolState.available, SIZE),
            })
          : null,
      ),
      setMeta(db, "indexed_slot", stateSlot),
      setMeta(db, "chain_slot", pool.context?.slot ?? stateSlot),
      setMeta(db, "indexed_at", at),
      setMeta(db, "last_error", null),
      setMeta(db, "last_error_at", null),
    )
    await fenced(db, lease, state)

    // 2–3. History: discover into the queue, then process it oldest first. A rate limit pauses history; state stays.
    let processed = 0,
      historyError = null,
      scanning = false
    try {
      for (const [name, address] of [
        ["pool", addr.pool],
        ["collection", addr.collection],
      ]) {
        const { writes, complete } = await discover(db, rpc, name, address)
        await fenced(db, lease, writes)
        if (!complete) scanning = true
      }
      // Older signatures may still be undiscovered while a scan is incomplete; processing waits so order holds.
      const queue = scanning
        ? []
        : ((
            await db
              .prepare(
                `SELECT signature, slot, misses FROM inventory_queue WHERE signature NOT IN (SELECT signature FROM inventory_events) ORDER BY slot, signature LIMIT ?`,
              )
              .bind(TX_PER_RUN)
              .all()
          ).results ?? [])
      // Previous owners come from the transfer history itself, so they stay right even when history lags state.
      // An asset without any history row records an unknown (null) previous owner rather than a guessed one.
      const owners = new Map(
        (
          (
            await db
              .prepare(
                `SELECT asset, to_owner FROM inventory_transfers t WHERE slot = (SELECT MAX(slot) FROM inventory_transfers u WHERE u.asset = t.asset)`,
              )
              .all()
          ).results ?? []
        ).map((r) => [r.asset, r.to_owner]),
      )
      const writes = [],
        skipped = []
      try {
        for (const [i, s] of queue.entries()) {
          if (i) await pause(TX_PAUSE_MS)
          const [tx] = (await rpc.batch([
            [
              "getTransaction",
              [
                s.signature,
                { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 0 },
              ],
            ],
          ])) as [ChainTransaction | null]
          if (!tx) {
            if (s.misses + 1 < MAX_MISSES) {
              // Probably not visible yet: keep order and try this one again next run.
              writes.push(
                db
                  .prepare("UPDATE inventory_queue SET misses = misses + 1 WHERE signature = ?")
                  .bind(s.signature),
              )
              break
            }
            writes.push(
              db
                .prepare(
                  `INSERT OR IGNORE INTO inventory_events (signature, slot, block_time, ok, kind, assets, indexed_at) VALUES (?, ?, NULL, 0, 'unavailable', '[]', ?)`,
                )
                .bind(s.signature, s.slot, at),
              db.prepare("DELETE FROM inventory_queue WHERE signature = ?").bind(s.signature),
            )
            skipped.push(s.signature)
            continue
          }
          processed++
          const read = readTransaction(tx)
          const touched = [...new Set(read.keys.filter((k) => addr.serialOf.has(k)))]
          writes.push(
            db
              .prepare(
                `INSERT OR IGNORE INTO inventory_events (signature, slot, block_time, ok, kind, assets, indexed_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
              )
              .bind(
                s.signature,
                read.slot,
                read.blockTime,
                read.ok ? 1 : 0,
                eventKind(read),
                JSON.stringify(touched.map((a) => addr.serialOf.get(a))),
                at,
              ),
            db.prepare("DELETE FROM inventory_queue WHERE signature = ?").bind(s.signature),
          )
          if (!read.ok) continue
          for (const c of read.core) {
            if (!addr.serialOf.has(c.asset)) continue
            const from = c.kind === "create" ? null : (owners.get(c.asset) ?? null)
            writes.push(
              db
                .prepare(
                  `INSERT OR IGNORE INTO inventory_transfers (signature, asset, serial, from_owner, to_owner, kind, slot, block_time) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                )
                .bind(
                  s.signature,
                  c.asset,
                  addr.serialOf.get(c.asset)!,
                  from,
                  c.owner,
                  c.kind,
                  read.slot,
                  read.blockTime,
                ),
            )
            owners.set(c.asset, c.owner)
          }
        }
      } catch (error) {
        historyError = errorMessage(error)
      }
      if (skipped.length && !historyError)
        historyError = `RPC returned no transaction for ${skipped.map((x) => x.slice(0, 8) + "…").join(", ")} after ${MAX_MISSES} runs; recorded as unavailable and skipped`
      await fenced(db, lease, [
        ...writes,
        db.prepare(
          "DELETE FROM inventory_queue WHERE signature IN (SELECT signature FROM inventory_events)",
        ),
        db.prepare(
          `UPDATE inventory_assets SET last_signature = (SELECT signature FROM inventory_transfers t WHERE t.asset = inventory_assets.id ORDER BY slot DESC LIMIT 1)`,
        ),
        setMeta(db, "history_at", at),
      ])
    } catch (error) {
      historyError = errorMessage(error)
    }
    const backlog = (await db.prepare("SELECT COUNT(*) AS n FROM inventory_queue").first())?.n ?? 0
    await fenced(db, lease, [
      setMeta(db, "history_error", historyError),
      setMeta(db, "backlog", backlog),
      setMeta(db, "scanning", scanning ? 1 : null),
    ])

    // 4. Off-chain metadata: assets whose URI has not been read, skipping recent failures until their retry time.
    const missing =
      (
        await db
          .prepare(`SELECT serial, uri FROM inventory_assets WHERE minted = 1 AND uri IS NOT NULL AND (metadata_uri IS NULL OR metadata_uri != uri)
      AND (metadata_retry_at IS NULL OR metadata_retry_at <= ?) ORDER BY metadata_retry_at IS NOT NULL, metadata_retry_at, serial LIMIT ?`)
          .bind(at, METADATA_PER_RUN)
          .all()
      ).results ?? []
    const loaded = await Promise.all(
      missing.map(async (row): Promise<[typeof row, string | null, string | null]> => {
        try {
          return [row, JSON.stringify(await fetchMetadata(row.uri)), null]
        } catch (error) {
          return [row, null, errorMessage(error)]
        }
      }),
    )
    if (loaded.length)
      await fenced(
        db,
        lease,
        loaded.map(([row, json, error]) =>
          db
            .prepare(
              "UPDATE inventory_assets SET metadata = ?, metadata_uri = ?, metadata_error = ?, metadata_retry_at = ? WHERE serial = ?",
            )
            .bind(
              json,
              json ? row.uri : null,
              error,
              json ? null : at + METADATA_RETRY_MS,
              row.serial,
            ),
        ),
      )
    await release()
    return {
      events: processed,
      backlog,
      scanning,
      historyError,
      indexedSlot: stateSlot,
      metadataLoaded: loaded.filter((l) => l[1]).length,
    }
  } catch (error) {
    // Only the lease holder records the failure; a run that lost its lease leaves the newer run's status alone.
    await fenced(db, lease, [
      setMeta(db, "last_error", errorMessage(error)),
      setMeta(db, "last_error_at", clock()),
    ]).catch(() => {})
    await release()
    throw error
  }
}
