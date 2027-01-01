import type {
  AccountData,
  Binding,
  ChainTransaction,
  IndexDb,
  IndexRow,
  Rpc,
  RpcCall,
  Statement,
} from "./types"
type Reply = { result?: unknown; error?: { code: number; message: string } }
type RpcRequest = { jsonrpc: string; id: number; method: string; params: unknown[] }
type Signatures = { signature: string; slot: number }[]
type ContextValue<T> = { context: { slot: number }; value: T }
type UpdateMode = "background" | "regular" | "delivery"
type IndexTrigger = "scheduled" | "refresh" | "local"
type IndexOptions = {
  db: IndexDb
  rpc: Rpc
  config: { programId: string }
  fetchMetadata: (uri: string) => Promise<unknown>
  clock?: () => number
  owner?: string
  pause?: (ms: number) => Promise<void>
  mode?: UpdateMode
  trigger?: IndexTrigger
}
const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e))
class RpcFailure extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message)
  }
}
class RpcConfigurationError extends RpcFailure {}

export const INDEX_RUN_FAILED = "The index could not update. Try again in a moment."
export const INDEX_HISTORY_FAILED = "The index history could not update."
export const INDEX_METADATA_FAILED = "The asset metadata could not update."

// For the server's log only. An answer of the API never names a setting.
const NO_RPC =
  "V3_RPC_URLS is not set, so no RPC was asked. To read Devnet locally, put it in .env (see .env.example). For fixed data, run node e2e/serve.ts."

export function logIndexFailure(stage: string, error: unknown) {
  const detail = error instanceof RpcFailure ? error.message : "Unexpected error"
  console.error("Index update failed", stage, detail)
}

// Kinds of the events that stand for a transaction whose contents were not read.
type Unread = "unavailable" | "unsupported-version"
type UnreadSummary = Record<Unread, { count: number; oldestAt: number | null }>
const UNREAD_KINDS = "('unavailable', 'unsupported-version')"
// JSON-RPC: the transaction's version is above the one the request allows.
const UNSUPPORTED_VERSION = -32015

// Edition V3 index: an event-backed, persistent index of the 100 pre-minted Core assets, kept in D1.
//
// Each run (cron every minute, or POST /api/v3/refresh):
//   1. reads all 100 asset accounts in one getMultipleAccounts call, plus the pool, and commits that on its own, so
//      current ownership and escrow availability equal chain state at `indexed_slot` even when history lags;
//   2. discovers new signatures for the pool (requests, settlements) and the collection (seeding and every transfer
//      of a collection asset) into a persisted queue. A scan capped by page limits saves where it stopped and
//      continues next run, so no signature between the saved cursor and the chain head is ever skipped;
//   3. once every scan is complete, processes the queue oldest first, at most TX_PER_RUN transactions per run, as
//      events plus one transfer row per Core transfer, with the previous owner taken from the transfer history. A
//      transaction the index cannot read becomes an event that says why (see requeue-unread.sql to read it again);
//   4. loads off-chain metadata for a few assets per run; failures are retried later without blocking others.
// Every write batch starts with a lease fence: a run that lost its lease cannot overwrite a newer run's state.
// Readers get the index slot, its age, the history backlog and errors, so lag is visible instead of hidden.
import { address, getProgramDerivedAddress } from "@solana/addresses"

import { MAX_TRANSACTION_VERSION } from "../../src/clusters.ts"
import {
  availableSerials,
  decodeAsset,
  decodePool,
  eventKind,
  fromBase64,
  isBurnedAsset,
  readTransaction,
} from "./decode.ts"
import { isQuickNode, isSupportedRpcEndpoint, quickNodeToken, rpcCandidates } from "./rpc-config"

export const SIZE = 100
const LEASE_MS = 120_000
const UPDATE_GAP_MS = { background: 0, regular: 45_000, delivery: 10_000 }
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

// The tables come from migrations/, applied before a Worker that reads them is deployed. Databases the Worker
// created before LUS-111 lack these two columns, and SQLite cannot add a column only when it is missing, so the
// deploy step (scripts/prepare-index.ts) and the writer both add exactly the ones a database lacks.
export const ADDED_COLUMNS = [
  ["v3_assets", "metadata_retry_at", "INTEGER"],
  ["v3_queue", "misses", "INTEGER NOT NULL DEFAULT 0"],
] as const
export const addedTables = [...new Set(ADDED_COLUMNS.map(([table]) => table))]
/** The ALTER statements a table still needs, given the column names it has. */
export function missingColumns(table: string, present: readonly string[]) {
  return ADDED_COLUMNS.filter(([name, column]) => name === table && !present.includes(column)).map(
    ([name, column, definition]) => `ALTER TABLE ${name} ADD COLUMN ${column} ${definition}`,
  )
}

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

const RATE_LIMIT_CODES = new Set([429, -32429, -32029])
// JSON-RPC errors that mean "this node cannot answer now" (internal error, unhealthy or behind): try the next URL.
const RETRYABLE = new Set([-32603, -32005, -32004, -32014, -32016])
// Providers can differ in the transaction versions they accept, so one answer like this does not decide.
const VERSION_REPLIES = new Set([UNSUPPORTED_VERSION, -32602])

// Public Devnet RPC rate-limits per method; a 429 (HTTP or per call) is retried with backoff.
// Several URLs fail over in order: some public endpoints refuse requests from Cloudflare Workers (HTTP 403).
export function rpcClient(
  urls: string | string[],
  doFetch: (url: string, init: RequestInit) => Promise<Response> = fetch,
  wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
  timeoutMs = RPC_TIMEOUT_MS,
) {
  const list = rpcCandidates(urls)
  let id = 0,
    current = 0
  const sendTo = async (url: string, body: RpcRequest): Promise<Reply | null> => {
    const endpoint = URL.parse(url)
    if (!endpoint) throw new RpcConfigurationError("Invalid RPC URL")
    const supported = isSupportedRpcEndpoint(url, endpoint)
    const headers = new Headers({ "content-type": "application/json" })
    let target = url
    if (isQuickNode(endpoint.hostname)) {
      const token = quickNodeToken(endpoint.pathname)
      if (
        endpoint.protocol !== "https:" ||
        endpoint.username ||
        endpoint.password ||
        endpoint.search ||
        endpoint.hash ||
        (endpoint.pathname !== "/" && !token)
      )
        throw new RpcConfigurationError("Unsupported QuickNode RPC URL format")
      if (token) {
        try {
          headers.set("x-token", decodeURIComponent(token))
        } catch {
          throw new RpcConfigurationError("Invalid QuickNode RPC token")
        }
        endpoint.pathname = "/"
        target = endpoint.href
      }
    }
    if (!supported) throw new RpcConfigurationError("Unsupported RPC URL format")
    // A hung request would hold the run (and its lease) until the platform kills it; give up after `timeoutMs`.
    const response = await doFetch(target, {
      method: "POST",
      headers,
      redirect: "error",
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    }).catch((error) => {
      throw new RpcFailure(`RPC ${error?.name === "TimeoutError" ? "timeout" : "network error"}`)
    })
    if (response.status === 429) return null
    if (!response.ok) throw new RpcFailure(`RPC HTTP ${response.status}`)
    const reply: Reply | null = await response.json().catch(() => null)
    if (
      !reply ||
      typeof reply !== "object" ||
      Object.hasOwn(reply, "result") === Object.hasOwn(reply, "error") ||
      ("error" in reply &&
        (!Number.isInteger(reply.error?.code) || typeof reply.error?.message !== "string"))
    )
      throw new RpcFailure("Invalid RPC response")
    if (reply.error) {
      if (RATE_LIMIT_CODES.has(reply.error.code)) return null
      const { code } = reply.error
      if (RETRYABLE.has(code) || (body.method === "getTransaction" && VERSION_REPLIES.has(code)))
        throw new RpcFailure(`RPC ${code}`, code)
    }
    return reply
  }
  const send = async (body: RpcRequest) => {
    if (!list.length) throw new RpcFailure(NO_RPC)
    let candidates = list.map((_, n) => (current + n) % list.length)
    const errors = new Map<number, RpcFailure>()
    for (let attempt = 0; candidates.length && attempt < 3; attempt++) {
      if (attempt) await wait(2000 * 2 ** (attempt - 1))
      const limitedEndpoints = []
      for (const i of candidates) {
        try {
          const reply = await sendTo(list[i], body)
          if (reply !== null) {
            current = i
            return reply
          }
          limitedEndpoints.push(i)
          errors.set(i, new RpcFailure("RPC rate limit (429)"))
        } catch (error) {
          errors.set(i, error instanceof RpcFailure ? error : new RpcFailure("RPC request failed"))
        }
      }
      candidates = limitedEndpoints
    }
    // An agreement requires the same code from every attempted endpoint.
    const [code, ...others] = new Set(
      [...errors.values()]
        .filter((error) => !(error instanceof RpcConfigurationError))
        .map((error) => error.code),
    )
    throw new RpcFailure(
      [...errors].map(([i, { message }]) => `Endpoint ${i + 1}: ${message}`).join("; "),
      others.length ? undefined : code,
    )
  }
  const unwrap = (reply: Reply) => {
    if (reply.error) throw new RpcFailure(`RPC ${reply.error.code}`, reply.error.code)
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
    (await db.prepare("SELECT value FROM v3_meta WHERE key = ?").bind(key).first())?.value ?? null
  )
}
const setMeta = (db: IndexDb, key: string, value: Binding) =>
  db
    .prepare(
      "INSERT INTO v3_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(key, value == null ? null : String(value))

const migrated = new WeakSet<IndexDb>()
async function migrateWriter(db: IndexDb, lease: string) {
  if (migrated.has(db)) return
  const changes = []
  for (const table of addedTables) {
    const { results } = await db.prepare(`PRAGMA table_info(${table})`).all()
    for (const sql of missingColumns(
      table,
      results.map((r) => String(r.name)),
    ))
      changes.push(db.prepare(sql))
  }
  if (changes.length) await fenced(db, lease, changes)
  migrated.add(db)
}

// Aborts the whole batch (one transaction) unless this run still holds the lease it took: json() on invalid text
// raises an error inside the transaction, so nothing in the batch is written.
const fence = (db: IndexDb, lease: string) =>
  db
    .prepare(
      `SELECT CASE WHEN EXISTS (SELECT 1 FROM v3_meta WHERE key = 'lease' AND value = ?) THEN 1 ELSE json('lease lost') END`,
    )
    .bind(lease)
const fenced = (db: IndexDb, lease: string, statements: Statement[]) =>
  db.batch([fence(db, lease), ...statements])

const currentUnreadSummary = `SELECT json_extract(summary.value, '$.counts')
  FROM v3_meta summary JOIN v3_meta history ON history.key = 'history_at'
  WHERE summary.key = 'unread_history' AND json_extract(summary.value, '$.checkpoint') = history.value`

const summarizeUnread = (db: IndexDb, checkpoint: string, changed: boolean) =>
  db
    .prepare(`INSERT INTO v3_meta (key, value)
    SELECT 'unread_history', json_object('checkpoint', ?, 'counts', json(COALESCE(
      (${currentUnreadSummary} AND NOT ?),
      (SELECT json_object(
        'unavailable', json_object(
          'count', COUNT(*) FILTER (WHERE kind = 'unavailable'),
          'oldestAt', MIN(indexed_at) FILTER (WHERE kind = 'unavailable')
        ),
        'unsupported-version', json_object(
          'count', COUNT(*) FILTER (WHERE kind = 'unsupported-version'),
          'oldestAt', MIN(indexed_at) FILTER (WHERE kind = 'unsupported-version')
        )
      ) FROM v3_events WHERE kind IN ${UNREAD_KINDS})
    ))) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
    .bind(checkpoint, Number(changed))

type Admission = { lease: string } | { skipped: true | "fresh"; retryAfterMs: number }

// One run at a time across isolates: a lease row in D1, taken with a conditional upsert.
async function takeLease(
  db: IndexDb,
  owner: string,
  at: number,
  mode: UpdateMode,
): Promise<Admission> {
  const lease = `${at + LEASE_MS}:${owner}`
  const delivery = mode === "delivery"
  const minGapMs = UPDATE_GAP_MS[mode]
  const attemptKeys = delivery
    ? ["delivery_attempted_at"]
    : ["attempted_at", "indexed_at", "last_error_at"]
  const keys = attemptKeys.map(() => "?").join(", ")
  const [, , { results }] = await db.batch([
    db
      .prepare(`INSERT INTO v3_meta (key, value) SELECT 'lease', ?
        WHERE ? = 0 OR NOT EXISTS (
          SELECT 1 FROM v3_meta WHERE key IN (${keys}) AND CAST(value AS INTEGER) > ?
        )
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
        WHERE CAST(substr(v3_meta.value, 1, instr(v3_meta.value, ':') - 1) AS INTEGER) <= ?`)
      .bind(lease, minGapMs, ...attemptKeys, at - minGapMs, at),
    db
      .prepare(`INSERT INTO v3_meta (key, value) SELECT key, ?
        FROM (SELECT 'attempted_at' AS key UNION ALL SELECT 'delivery_attempted_at' WHERE ?)
        WHERE EXISTS (SELECT 1 FROM v3_meta WHERE key = 'lease' AND value = ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
      .bind(String(at), Number(delivery), lease),
    db
      .prepare(`SELECT key, value FROM v3_meta WHERE key = 'lease' OR key IN (${keys})`)
      .bind(...attemptKeys),
  ])
  const state = Object.fromEntries((results ?? []).map(({ key, value }) => [key, value]))
  if (state.lease === lease) return { lease }

  const lastAttempt = Math.max(...attemptKeys.map((key) => Number(state[key] ?? 0)))
  const wait = lastAttempt + minGapMs - at
  const running = Number(state.lease?.split(":")[0]) > at
  return {
    skipped: !running && wait > 0 ? "fresh" : true,
    retryAfterMs: running ? 1000 : Math.max(wait, 1),
  }
}

// Discovers signatures newer than the address's cursor into v3_queue, newest page first. A scan that hits the page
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
      .prepare("INSERT OR IGNORE INTO v3_queue (signature, slot, address) VALUES (?, ?, ?)")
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

// Sets the previous owner of every transfer from `slot` on to the receiver of the coin's transfer before it. A
// transaction that was not read, or is still queued, can hold a transfer of any coin. When one lies in between,
// the previous owner is unknown (null) rather than guessed. So is that of an asset without an earlier transfer. Only
// a settlement sends a coin with the pool's authority, so the pool stays as its previous owner. On any other transfer
// the pool can be an older guess and is set again.
const linkOwners = (db: IndexDb, pool: string, slot: number) =>
  db
    .prepare(
      `WITH unread AS MATERIALIZED (
         SELECT slot FROM v3_events WHERE kind IN ${UNREAD_KINDS} UNION SELECT slot FROM v3_queue
       )
       UPDATE v3_transfers AS t SET from_owner = CASE WHEN kind = 'create' THEN NULL WHEN from_owner = ? AND EXISTS (
         SELECT 1 FROM v3_events e WHERE e.signature = t.signature AND e.kind = 'settle'
       ) THEN from_owner ELSE (
         SELECT p.to_owner FROM v3_transfers p
         WHERE p.asset = t.asset AND (p.slot, p.signature) < (t.slot, t.signature)
           AND NOT EXISTS (SELECT 1 FROM unread WHERE slot BETWEEN p.slot AND t.slot)
         ORDER BY p.slot DESC, p.signature DESC LIMIT 1
       ) END WHERE slot >= ?`,
    )
    .bind(pool, slot)

let lastRunAddresses: Awaited<ReturnType<typeof addresses>> | undefined

export async function runIndex({
  db,
  rpc,
  config,
  fetchMetadata,
  clock = now,
  owner = crypto.randomUUID(),
  pause = (ms) => new Promise<void>((r) => setTimeout(r, ms)),
  mode = "background",
  trigger = "local",
}: IndexOptions) {
  const at = clock()
  const admission = await takeLease(db, owner, at, mode)
  if ("skipped" in admission)
    return { skipped: admission.skipped, retryAfterMs: admission.retryAfterMs }
  const { lease } = admission
  // Keep the checkpoint numeric for status readers and preserve the writer's format for cache matching.
  const checkpoint = at.toExponential()
  let historyCommitted = false
  let historyAt: number | null = null
  let unread: UnreadSummary | null = null
  const release = () =>
    db
      .prepare(`UPDATE v3_meta SET value = '0:' WHERE key = 'lease' AND value = ?`)
      .bind(lease)
      .run()
  try {
    await migrateWriter(db, lease)
    const { programId } = config
    const addr =
      lastRunAddresses?.program === programId ? lastRunAddresses : await addresses({ programId })
    lastRunAddresses = addr
    // 1. State first: current owner of all 100 assets in one getMultipleAccounts call, plus the pool.
    const [assets, pool] = (await rpc.batch([
      ["getMultipleAccounts", [[...addr.assets], { encoding: "base64", commitment: "confirmed" }]],
      ["getAccountInfo", [addr.pool, { encoding: "base64", commitment: "confirmed" }]],
    ])) as [ContextValue<(AccountData | null)[]>, ContextValue<AccountData | null>]
    const stateSlot = assets.context.slot
    const state = []
    assets.value.forEach((account, i) => {
      const id = addr.assets[i],
        serial = i + 1
      const bytes = account && fromBase64(account.data[0])
      // No asset is there: not minted yet, or burned. The history tells which.
      if (!bytes || isBurnedAsset(account.owner, bytes)) {
        state.push(
          db
            .prepare(`INSERT INTO v3_assets (serial, id, minted, owner, in_escrow, updated_slot) VALUES (?, ?, 0, NULL, 0, ?)
          ON CONFLICT(serial) DO UPDATE SET minted = 0, owner = NULL, in_escrow = 0, updated_slot = excluded.updated_slot`)
            .bind(serial, id, stateSlot),
        )
        return
      }
      const asset = decodeAsset(bytes)
      state.push(
        db
          .prepare(`INSERT INTO v3_assets (serial, id, minted, owner, in_escrow, name, uri, collection, updated_slot) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?)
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
    const poolState = pool.value ? decodePool(fromBase64(pool.value.data[0])) : null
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
                `SELECT q.signature, q.slot, q.address, q.misses, e.kind FROM v3_queue q
                 LEFT JOIN v3_events e ON e.signature = q.signature
                 WHERE e.signature IS NULL OR (q.address = 'requeue' AND e.kind IN ${UNREAD_KINDS})
                 ORDER BY q.slot, q.signature LIMIT ?`,
              )
              .bind(TX_PER_RUN)
              .all()
          ).results ?? [])
      const writes: Statement[] = []
      const skipped: string[] = []
      let unreadChanged = false
      // Records a transaction without its contents. The pool's list holds every purchase, settlement and refund,
      // so each one is logged with what is needed to look it up.
      const skip = (s: IndexRow, kind: Unread) => {
        console.error(
          "Index transaction not read",
          JSON.stringify({
            signature: s.signature,
            slot: s.slot,
            reason: kind,
            source: s.address,
          }),
        )
        unreadChanged ||= s.kind !== kind
        writes.push(
          db
            .prepare(
              `INSERT INTO v3_events (signature, slot, block_time, ok, kind, assets, indexed_at) VALUES (?, ?, NULL, 0, ?, '[]', ?)
               ON CONFLICT(signature) DO UPDATE SET kind = excluded.kind WHERE v3_events.kind IN ${UNREAD_KINDS}`,
            )
            .bind(s.signature, s.slot, kind, at),
          db.prepare("DELETE FROM v3_queue WHERE signature = ?").bind(s.signature),
        )
        skipped.push(`${s.signature.slice(0, 8)}… recorded as ${kind}`)
      }
      try {
        for (const [i, s] of queue.entries()) {
          if (i) await pause(TX_PAUSE_MS)
          let tx: ChainTransaction | null
          try {
            ;[tx] = (await rpc.batch([
              [
                "getTransaction",
                [
                  s.signature,
                  {
                    encoding: "json",
                    commitment: "confirmed",
                    maxSupportedTransactionVersion: MAX_TRANSACTION_VERSION,
                  },
                ],
              ],
            ])) as [ChainTransaction | null]
          } catch (error) {
            if (!(error instanceof RpcFailure) || error.code !== UNSUPPORTED_VERSION) throw error
            skip(s, "unsupported-version")
            continue
          }
          if (!tx) {
            if (s.misses + 1 < MAX_MISSES) {
              // Probably not visible yet: keep order and try this one again next run.
              writes.push(
                db
                  .prepare("UPDATE v3_queue SET misses = misses + 1 WHERE signature = ?")
                  .bind(s.signature),
              )
              break
            }
            skip(s, "unavailable")
            continue
          }
          const read = readTransaction(tx, config.programId)
          processed++
          unreadChanged ||= s.address === "requeue"
          const touched = [...new Set(read.keys.filter((k) => addr.serialOf.has(k)))]
          writes.push(
            db
              .prepare(
                `INSERT INTO v3_events (signature, slot, block_time, ok, kind, assets, indexed_at) VALUES (?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(signature) DO UPDATE SET slot = excluded.slot, block_time = excluded.block_time,
                   ok = excluded.ok, kind = excluded.kind, assets = excluded.assets, indexed_at = excluded.indexed_at
                 WHERE v3_events.kind IN ${UNREAD_KINDS}`,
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
          )
          if (!read.ok) continue
          for (const c of read.core) {
            if (!addr.serialOf.has(c.asset)) continue
            // A coin that moves twice in one transaction keeps one row, from its first owner to its last.
            writes.push(
              db
                .prepare(
                  `INSERT INTO v3_transfers (signature, asset, serial, from_owner, to_owner, kind, slot, block_time) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                  ON CONFLICT(signature, asset) DO UPDATE SET to_owner = excluded.to_owner,
                  kind = CASE WHEN kind = 'create' THEN kind ELSE excluded.kind END`,
                )
                .bind(
                  s.signature,
                  c.asset,
                  addr.serialOf.get(c.asset)!,
                  c.kind === "transfer" && c.authority === addr.pool ? addr.pool : null,
                  c.owner,
                  c.kind,
                  read.slot,
                  read.blockTime,
                ),
            )
          }
        }
      } catch (error) {
        logIndexFailure("history", error)
        historyError = errorMessage(error)
      }
      if (skipped.length && !historyError)
        historyError = `Transactions skipped: ${skipped.join(", ")}`
      await fenced(db, lease, [
        ...writes,
        db.prepare(`DELETE FROM v3_queue AS q WHERE EXISTS (
          SELECT 1 FROM v3_events e WHERE e.signature = q.signature
            AND (q.address != 'requeue' OR e.kind NOT IN ${UNREAD_KINDS})
        )`),
        ...(queue.length ? [linkOwners(db, addr.pool, queue[0].slot)] : []),
        db.prepare(
          `UPDATE v3_assets SET last_signature = (SELECT signature FROM v3_transfers t WHERE t.asset = v3_assets.id ORDER BY slot DESC LIMIT 1)`,
        ),
        summarizeUnread(db, checkpoint, unreadChanged),
        setMeta(db, "history_at", checkpoint),
      ])
      historyCommitted = true
      historyAt = at
    } catch (error) {
      logIndexFailure("history", error)
      historyError = errorMessage(error)
    }
    const history = await db
      .prepare(`SELECT COUNT(*) AS n,
        (SELECT value FROM v3_meta WHERE key = 'history_at') AS history_at,
        CASE WHEN MAX(q.address = 'requeue' AND e.signature IS NULL) IS NOT 1
          THEN (${currentUnreadSummary}) END AS value
        FROM v3_queue q LEFT JOIN v3_events e ON q.address = 'requeue' AND e.signature = q.signature`)
      .first()
    if (!historyCommitted && history?.history_at) historyAt = Number(history.history_at)
    if (history?.value && (!historyCommitted || history.history_at === checkpoint))
      unread = JSON.parse(history.value) as UnreadSummary
    const backlog = history?.n ?? 0
    await fenced(db, lease, [
      setMeta(db, "history_error", historyError ? INDEX_HISTORY_FAILED : null),
      setMeta(db, "backlog", backlog),
      setMeta(db, "scanning", scanning ? 1 : null),
    ])
    // 4. Off-chain metadata: assets whose URI has not been read, skipping recent failures until their retry time.
    const missing =
      (
        await db
          .prepare(`SELECT serial, uri FROM v3_assets WHERE minted = 1 AND uri IS NOT NULL AND (metadata_uri IS NULL OR metadata_uri != uri)
      AND (metadata_retry_at IS NULL OR metadata_retry_at <= ?) ORDER BY metadata_retry_at IS NOT NULL, metadata_retry_at, serial LIMIT ?`)
          .bind(at, METADATA_PER_RUN)
          .all()
      ).results ?? []
    const loaded = await Promise.all(
      missing.map(async (row): Promise<[typeof row, string | null, string | null]> => {
        try {
          return [row, JSON.stringify(await fetchMetadata(row.uri)), null]
        } catch (error) {
          logIndexFailure("metadata", error)
          return [row, null, INDEX_METADATA_FAILED]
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
              "UPDATE v3_assets SET metadata = ?, metadata_uri = ?, metadata_error = ?, metadata_retry_at = ? WHERE serial = ?",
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
      setMeta(db, "last_error", INDEX_RUN_FAILED),
      setMeta(db, "last_error_at", at),
    ]).catch(() => {})
    await release()
    throw error
  } finally {
    const entry = {
      message: "Index history checked",
      trigger,
      startedAt: at,
      historyCommitted,
      historyAt,
      unread,
    }
    if (!unread || Object.values(unread).some(({ count }) => count > 0)) console.warn(entry)
    else console.log(entry)
  }
}
