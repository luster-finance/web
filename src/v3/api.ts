import { setMachine } from "../gacha/values.ts"
import { watch } from "../live/feed.ts"
import type { Inventory, Detail, Events, IndexStatus } from "./types"
// Browser client for the Edition V3 index (/api/v3/*, served by worker/v3/api.ts).
export class IndexError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

export async function get<T>(url: string, init?: RequestInit): Promise<T> {
  let response
  try {
    response = await fetch(url, { headers: { accept: "application/json" }, ...init })
  } catch {
    throw new IndexError("The index could not be reached. Check your connection and try again.", 0)
  }
  let body = null
  try {
    body = await response.json()
  } catch {}
  if (!response.ok)
    throw new IndexError(
      body?.error ?? `The index answered HTTP ${response.status}.`,
      response.status,
    )
  if (body === null || typeof body !== "object")
    throw new IndexError("The index returned an invalid response.", response.status)
  if (body.index) noteBackend(body.index)
  return body
}

// Which backend answers this deployment's reads, learnt from the first index response: the Luster indexer (live
// feed, optionally trading) or the D1 index. Null until then.
let live: IndexStatus["live"] | null | undefined
function noteBackend(index: IndexStatus) {
  live = index.live ?? null
  if (index.live) watch(index.live.cursor)
  if (index.machine) setMachine(index.machine)
}
/** `undefined`: not known yet. `null`: the D1 index. Otherwise the live feed's state. */
export const liveBackend = () => live

export const inventory = ({
  page = 1,
  limit = 20,
  status = "all",
  owner,
}: { page?: number; limit?: number; status?: string; owner?: string } = {}) =>
  get<Inventory>(
    `/api/v3/inventory?${new URLSearchParams({ page: String(page), limit: String(limit), status, ...(owner ? { owner } : {}) })}`,
  )
export const assetBySerial = (serial: number) => get<Detail>(`/api/v3/assets/${serial}`)
export const events = ({ page = 1, limit = 20 } = {}) =>
  get<Events>(`/api/v3/events?${new URLSearchParams({ page: String(page), limit: String(limit) })}`)
export const refresh = ({ force = false } = {}) =>
  get<{ result?: { skipped?: boolean | string } }>("/api/v3/refresh" + (force ? "?force=1" : ""), {
    method: "POST",
  })

// Cron runs can be rate-limited by public Devnet RPCs; a run started from a page request is not. When a page finds
// the index older than a minute, it asks for one run (the server allows about one a minute) and then reloads.
let syncing: Promise<void> | null = null
const waits = new WeakMap<() => void, number>()
export function syncIfStale(index: IndexStatus, reload: () => void) {
  // The indexer pushes changes over the live feed: there is no run to ask for and nothing to poll.
  if (index?.live) return
  // A run already holds the lease: read again shortly (a bounded number of times) instead of competing with it.
  if (index?.running) {
    const n = waits.get(reload) ?? 0
    if (n < 6) {
      waits.set(reload, n + 1)
      setTimeout(reload, 10_000)
    }
    return
  }
  waits.delete(reload)
  if (syncing || !index || (index.indexedAt && (index.ageMs ?? Infinity) < 60_000)) return
  syncing = refresh()
    .then((r) => {
      if (r?.result && !r.result.skipped) reload()
    })
    .catch(() => {})
    .finally(() => {
      syncing = null
    })
}

// Raw RPC errors stay in the API response; pages show a short reason.
const reason = (error: string) =>
  /429|rate limit/i.test(error)
    ? "public RPC rate limit"
    : /403|blocked/i.test(error)
      ? "RPC refused this server"
      : /timeout/i.test(error)
        ? "RPC timeout"
        : /no transaction for/i.test(error)
          ? "a transaction the RPC could not return was skipped"
          : String(error).slice(0, 60)

// Index freshness in words, so pages never present stale data as current.
export function freshness(index: IndexStatus) {
  if (index?.live)
    return {
      tone: "ok",
      text: `Reading the indexer at slot ${index.indexedSlot?.toLocaleString("en-US") ?? "—"}`,
    }
  if (!index?.indexedAt && index?.lastError)
    return {
      tone: "warn",
      text: `Indexing is failing (${reason(index.lastError)}). It retries every minute; nothing below is shown until it succeeds.`,
    }
  if (!index?.indexedAt)
    return { tone: "pending", text: "Not indexed yet. The first run starts within a minute." }
  const s = Math.round((index.ageMs ?? 0) / 1000)
  const lag = index.backlog
    ? ` · history ${index.backlog} transaction${index.backlog === 1 ? "" : "s"} behind`
    : ""
  const scan = index.scanning ? " · reading older history" : ""
  const history = index.historyError
    ? ` · history paused (${reason(index.historyError)}); owners are current`
    : ""
  const error =
    index.lastError && (index.lastErrorAt ?? 0) > index.indexedAt
      ? ` · last run failed (${reason(index.lastError)})`
      : ""
  const tone = error || s > 120 ? "warn" : index.running || index.refreshing ? "pending" : "ok"
  return {
    tone,
    text: `Owners read at slot ${index.indexedSlot?.toLocaleString("en-US")}, ${s < 60 ? s + "s" : Math.round(s / 60) + " min"} ago${index.running || index.refreshing ? " · updating now" : ""}${lag}${scan}${history}${error}`,
  }
}
