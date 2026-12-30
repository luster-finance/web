// Read API over the Edition V3 index. Snapshots carry index status, so the page can show lag,
// pending runs and failures instead of presenting stale data as current.
import { clusters } from "../../src/clusters.ts"
import {
  addresses,
  INDEX_HISTORY_FAILED,
  INDEX_METADATA_FAILED,
  INDEX_RUN_FAILED,
  logIndexFailure,
  rpcClient,
  runIndex,
  SIZE,
} from "./indexer.ts"
import { rpcConfigCompatibility } from "./rpc-config"
import type { IndexDb, IndexEnv, IndexContext, Statement, IndexRow } from "./types"

const STALE_MS = 15_000
const ALLOWED_METADATA = "https://testnet.luster.finance/inventory/"
const DEFAULT_LIMIT = 20
const MAX_LIMIT = 50

// api.devnet.solana.com and devnet.rpcpool.com refuse requests from Cloudflare Workers (CF-Worker header, HTTP 403);
// set V3_RPC_URLS (secret) to a keyed endpoint for production. There is no default: the public
// endpoints limit the requests of an address, and buyers' browsers need them to check the block value of a draw.
export const v3Config = (env: IndexEnv) => ({
  programId: env.V3_PROGRAM_ID || clusters.devnet.programId,
  rpc: env.V3_RPC_URLS,
})

export class NotFound extends Error {}
export class Invalid extends Error {}

function metadataFetcher(env: IndexEnv) {
  return async (uri: string) => {
    // Only this edition's static files: the index never fetches arbitrary URIs written on chain.
    if (!uri.startsWith(ALLOWED_METADATA))
      throw new Error("Metadata URI is outside " + ALLOWED_METADATA)
    const request = new Request(uri)
    const response = env.ASSETS ? await env.ASSETS.fetch(request) : await fetch(request)
    if (!response.ok) throw new Error(`Metadata HTTP ${response.status}`)
    const json = await response.json()
    if (typeof json?.name !== "string" || !Array.isArray(json.attributes))
      throw new Error("Metadata JSON is incomplete")
    return json
  }
}

type IndexRunOptions = Omit<Partial<Parameters<typeof runIndex>[0]>, "onIndexWriteCommitted"> & {
  scheduled?: { cron: string; publicTestnetCrons: readonly string[] }
}

export function indexRun(env: IndexEnv, { scheduled, ...options }: IndexRunOptions = {}) {
  if (!env.INDEX_DB) throw new Error("INDEX_DB is not bound")
  const config = v3Config(env)
  const publicTestnetCron = scheduled?.publicTestnetCrons.includes(scheduled.cron)
  if (publicTestnetCron)
    console.info({ rpcConfigCompatibility: rpcConfigCompatibility(config.rpc) })
  return runIndex({
    db: env.INDEX_DB,
    rpc: rpcClient(config.rpc ?? ""),
    config,
    fetchMetadata: metadataFetcher(env),
    ...options,
    onIndexWriteCommitted: publicTestnetCron
      ? () => console.info({ indexWriteCommitted: true })
      : undefined,
  })
}

const statusQuery = (db: IndexDb) =>
  db.prepare(
    `SELECT key, value FROM v3_meta WHERE key IN ('indexed_slot','chain_slot','indexed_at','last_error','last_error_at','pool','lease','backlog','history_error','history_at','seed','scanning')`,
  )
const countsQuery = (db: IndexDb) =>
  db.prepare(
    `SELECT COUNT(*) AS indexed, SUM(minted) AS minted, SUM(in_escrow) AS in_escrow FROM v3_assets`,
  )
async function status(db: IndexDb, at: number) {
  return statusFrom((await statusQuery(db).all()).results ?? [], at)
}

// One response, one snapshot: D1 runs a batch as a single transaction, so status, totals, rows and counts
// agree even when an index run commits in between.
async function snapshot(db: IndexDb, statements: Statement[]) {
  const results = await db.batch([statusQuery(db), countsQuery(db), ...statements])
  return results.map((r) => r.results ?? [])
}

function statusFrom(rows: IndexRow[], at: number) {
  const m = Object.fromEntries(rows.map((r) => [r.key, r.value]))
  const indexedAt = m.indexed_at ? Number(m.indexed_at) : null
  const leaseUntil = m.lease ? Number(m.lease.split(":")[0]) : 0
  return {
    indexedSlot: m.indexed_slot ? Number(m.indexed_slot) : null,
    chainSlotAtIndex: m.chain_slot ? Number(m.chain_slot) : null,
    indexedAt,
    ageMs: indexedAt ? at - indexedAt : null,
    running: leaseUntil > at,
    backlog: m.backlog ? Number(m.backlog) : 0,
    historyError: m.history_error ? INDEX_HISTORY_FAILED : null,
    historyAt: m.history_at ? Number(m.history_at) : null,
    scanning: !!m.scanning,
    seed: m.seed ? JSON.parse(m.seed) : null,
    lastError: m.last_error ? INDEX_RUN_FAILED : null,
    lastErrorAt: m.last_error_at ? Number(m.last_error_at) : null,
    pool: m.pool ? JSON.parse(m.pool) : null,
  }
}

function assetView(row: IndexRow) {
  let metadata = null
  try {
    metadata = row.metadata ? JSON.parse(row.metadata) : null
  } catch {}
  return {
    serial: row.serial,
    id: row.id,
    minted: !!row.minted,
    owner: row.owner,
    inEscrow: !!row.in_escrow,
    name: row.name,
    uri: row.uri,
    collection: row.collection,
    metadata,
    metadataError: row.metadata_error ? INDEX_METADATA_FAILED : null,
    updatedSlot: row.updated_slot,
    lastSignature: row.last_signature,
  }
}

function countsFrom(r: IndexRow) {
  const minted = r?.minted ?? 0,
    inEscrow = r?.in_escrow ?? 0
  return { size: SIZE, indexed: r?.indexed ?? 0, minted, inEscrow, claimed: minted - inEscrow }
}

const page = (params: URLSearchParams) => {
  const p = Number(params.get("page") ?? 1),
    l = Number(params.get("limit") ?? DEFAULT_LIMIT)
  if (!Number.isInteger(p) || p < 1 || !Number.isInteger(l) || l < 1 || l > MAX_LIMIT)
    throw new Invalid(`page must be 1 or more and limit 1 to ${MAX_LIMIT}`)
  return { page: p, limit: l, offset: (p - 1) * l }
}

const isAddress = (s: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s ?? "")

// Runs happen on the one-minute cron (up to 15 minutes of wall time) and on POST /refresh. A run started from
// waitUntil on a read would be cancelled after 30 seconds while paced RPC calls are still in flight, so reads
// only report staleness. Local dev (no cron) still freshens on read.
function freshen(
  env: IndexEnv,
  ctx: IndexContext | null,
  st: ReturnType<typeof statusFrom>,
  at: number,
) {
  if (!ctx?.local || st.running || (st.indexedAt && at - st.indexedAt < STALE_MS)) return false
  ctx.waitUntil(indexRun(env).catch((error) => logIndexFailure("local update", error)))
  return true
}

export async function handleV3(
  request: Request,
  env: IndexEnv,
  ctx: IndexContext | null,
  at = Date.now(),
) {
  const url = new URL(request.url)
  const db = env.INDEX_DB
  if (!db)
    return { status: 503, body: { error: "The index database is not configured.", code: "config" } }
  const route = url.pathname.replace(/^\/api\/v3/, "")
  const { program, pool, collection, assets } = await addresses(v3Config(env))
  const base = { edition: "V3", network: "devnet", program, pool, collection }

  if (route === "/inventory" && request.method === "GET") {
    const { page: p, limit, offset } = page(url.searchParams)
    const filter = url.searchParams.get("status") ?? "all"
    const owner = url.searchParams.get("owner")
    if (!["all", "escrow", "claimed"].includes(filter))
      throw new Invalid("status must be all, escrow or claimed")
    if (owner && !isAddress(owner)) throw new Invalid("owner must be a Solana address")
    const where = [
      filter === "escrow"
        ? "in_escrow = 1"
        : filter === "claimed"
          ? "minted = 1 AND in_escrow = 0"
          : null,
      owner ? "owner = ?" : null,
    ].filter(Boolean)
    const clause = where.length ? "WHERE " + where.join(" AND ") : ""
    const binds = owner ? [owner] : []
    const [meta, [c], [{ n: total }], rows] = await snapshot(db, [
      db.prepare(`SELECT COUNT(*) AS n FROM v3_assets ${clause}`).bind(...binds),
      db
        .prepare(`SELECT * FROM v3_assets ${clause} ORDER BY serial LIMIT ? OFFSET ?`)
        .bind(...binds, limit, offset),
    ])
    const st = statusFrom(meta, at)
    const refreshing = freshen(env, ctx, st, at)
    return {
      status: 200,
      body: {
        ...base,
        index: { ...st, refreshing },
        counts: countsFrom(c),
        page: p,
        limit,
        total,
        pages: Math.max(1, Math.ceil(total / limit)),
        items: rows.map(assetView),
      },
    }
  }

  const assetMatch = /^\/assets\/(\d{1,3})$/.exec(route)
  if (assetMatch && request.method === "GET") {
    const serial = Number(assetMatch[1])
    if (serial < 1 || serial > SIZE) throw new NotFound("No such serial")
    const [meta, , [row], history] = await snapshot(db, [
      db.prepare("SELECT * FROM v3_assets WHERE serial = ?").bind(serial),
      db
        .prepare(
          "SELECT signature, from_owner, to_owner, kind, slot, block_time FROM v3_transfers WHERE serial = ? ORDER BY slot DESC LIMIT 50",
        )
        .bind(serial),
    ])
    const st = statusFrom(meta, at)
    freshen(env, ctx, st, at)
    return {
      status: 200,
      body: {
        ...base,
        index: st,
        asset: row
          ? assetView(row)
          : {
              serial,
              id: assets[serial - 1],
              minted: false,
              indexed: false,
            },
        history: history.map((h) => ({
          signature: h.signature,
          from: h.from_owner,
          to: h.to_owner,
          kind: h.kind,
          slot: h.slot,
          blockTime: h.block_time,
        })),
      },
    }
  }

  const txMatch = /^\/tx\/([1-9A-HJ-NP-Za-km-z]{64,90})$/.exec(route)
  if (txMatch && request.method === "GET") {
    const [meta, , [event], transfers] = await snapshot(db, [
      db.prepare("SELECT * FROM v3_events WHERE signature = ?").bind(txMatch[1]),
      db
        .prepare(
          "SELECT asset, serial, from_owner, to_owner, kind, slot FROM v3_transfers WHERE signature = ?",
        )
        .bind(txMatch[1]),
    ])
    const st = statusFrom(meta, at)
    const refreshing = event ? false : freshen(env, ctx, { ...st, indexedAt: 0 }, at)
    return {
      status: 200,
      body: {
        ...base,
        index: { ...st, refreshing },
        indexed: !!event,
        event: event && {
          signature: event.signature,
          slot: event.slot,
          blockTime: event.block_time,
          ok: !!event.ok,
          kind: event.kind,
          serials: JSON.parse(event.assets),
        },
        transfers: transfers.map((t) => ({
          asset: t.asset,
          serial: t.serial,
          from: t.from_owner,
          to: t.to_owner,
          kind: t.kind,
          slot: t.slot,
        })),
      },
    }
  }

  if (route === "/events" && request.method === "GET") {
    const { page: p, limit, offset } = page(url.searchParams)
    const [meta, , [{ n: total }], rows] = await snapshot(db, [
      db.prepare("SELECT COUNT(*) AS n FROM v3_events"),
      db
        .prepare("SELECT * FROM v3_events ORDER BY slot DESC, signature LIMIT ? OFFSET ?")
        .bind(limit, offset),
    ])
    const st = statusFrom(meta, at)
    // Local dev has no cron: an Activity-first session still starts indexing (production reads never do).
    const refreshing = freshen(env, ctx, st, at)
    return {
      status: 200,
      body: {
        ...base,
        index: { ...st, refreshing },
        page: p,
        limit,
        total,
        pages: Math.max(1, Math.ceil(total / limit)),
        items: rows.map((e) => ({
          signature: e.signature,
          slot: e.slot,
          blockTime: e.block_time,
          ok: !!e.ok,
          kind: e.kind,
          serials: JSON.parse(e.assets),
        })),
      },
    }
  }

  if (route === "/refresh" && request.method === "POST") {
    const delivery = url.searchParams.get("force") === "1"
    try {
      const run = await indexRun(env, {
        clock: () => at,
        mode: delivery ? "delivery" : "regular",
      })
      const result = run.skipped
        ? { skipped: run.skipped, ...(delivery && { retryAfterMs: run.retryAfterMs }) }
        : { ...run, historyError: run.historyError ? INDEX_HISTORY_FAILED : null }
      return { status: 200, body: { ...base, result, index: await status(db, Date.now()) } }
    } catch (error) {
      logIndexFailure("refresh", error)
      return {
        status: 502,
        body: { error: INDEX_RUN_FAILED, code: "upstream" },
      }
    }
  }
  throw new NotFound("Not found")
}
