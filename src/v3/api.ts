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

// The Worker owns updates. While it is running, reread the snapshot without starting another run.
const waits = new WeakMap<() => void, number>()
export function readAfterRun(index: IndexStatus, reload: () => void) {
  if (index.running || index.refreshing) {
    const attempts = waits.get(reload) ?? 0
    if (attempts < 6) {
      waits.set(reload, attempts + 1)
      setTimeout(reload, 10_000)
    }
  } else waits.delete(reload)
}
