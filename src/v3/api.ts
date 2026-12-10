import { ago } from "../ui"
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

async function get<T>(path: string, init?: RequestInit): Promise<T> {
  let response
  try {
    response = await fetch("/api/v3" + path, { headers: { accept: "application/json" }, ...init })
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
  return body
}

export const inventory = ({
  page = 1,
  limit = 20,
  status = "all",
  owner,
}: { page?: number; limit?: number; status?: string; owner?: string } = {}) =>
  get<Inventory>(
    `/inventory?${new URLSearchParams({ page: String(page), limit: String(limit), status, ...(owner ? { owner } : {}) })}`,
  )
export const assetBySerial = (serial: number) => get<Detail>(`/assets/${serial}`)
export const events = ({ page = 1, limit = 20 } = {}) =>
  get<Events>(`/events?${new URLSearchParams({ page: String(page), limit: String(limit) })}`)
export const refresh = ({ force = false } = {}) =>
  get<{ result?: { skipped?: boolean | string } }>("/refresh" + (force ? "?force=1" : ""), {
    method: "POST",
  })

// While the worker owns a run, reread its snapshot. Browsing never requests an index run.
const waits = new WeakMap<() => void, number>()
export function readAfterRun(index: IndexStatus, reload: () => void) {
  const n = waits.get(reload) ?? 0
  if (index.running || index.refreshing) {
    if (n < 6) {
      waits.set(reload, n + 1)
      setTimeout(reload, 10_000)
    }
  } else waits.delete(reload)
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
  if (!index?.indexedAt && index?.lastError)
    return {
      tone: "warn",
      label: "Index unavailable",
      text: `No successful index update (${reason(index.lastError)}).`,
    }
  if (!index?.indexedAt)
    return { tone: "pending", label: "Not indexed yet", text: "The index has no snapshot yet." }
  const s = Math.round((index.ageMs ?? 0) / 1000)
  const lag = index.backlog
    ? ` · history ${index.backlog} transaction${index.backlog === 1 ? "" : "s"} behind`
    : ""
  const scan = index.scanning ? " · reading older history" : ""
  const history = index.historyError ? ` · history paused (${reason(index.historyError)})` : ""
  const error =
    index.lastError && (index.lastErrorAt ?? 0) > index.indexedAt
      ? ` · last run failed (${reason(index.lastError)})`
      : ""
  const tone = error || s > 120 ? "warn" : index.running || index.refreshing ? "pending" : "ok"
  return {
    tone,
    label: (tone === "warn" ? "Last indexed " : "Updated ") + ago(index.ageMs),
    text: `Owners read at slot ${index.indexedSlot?.toLocaleString("en-US")}, ${s < 60 ? s + "s" : Math.round(s / 60) + " min"} ago${index.running || index.refreshing ? " · updating now" : ""}${lag}${scan}${history}${error}`,
  }
}
