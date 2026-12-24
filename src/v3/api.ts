import { NoAnswer, within } from "../gacha/deadline"
import { ReadCache } from "../read-cache"
import { walletScope } from "../wallet-scope"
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

const unreachable = () =>
  new IndexError("Couldn't load this data. Check your connection and try again.", 0)

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response
  try {
    response = await fetch("/api/v3" + path, { headers: { accept: "application/json" }, ...init })
  } catch {
    throw unreachable()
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

// The throttled testnet sample took up to 4.8s, and the 8s design-review read still needs to finish.
export const INDEX_READ_MS = 10_000
async function get<T>(path: string): Promise<T> {
  const controller = new AbortController()
  try {
    return await within(INDEX_READ_MS, request<T>(path, { signal: controller.signal }))
  } catch (error) {
    if (!(error instanceof NoAnswer)) throw error
    controller.abort()
    throw unreachable()
  }
}

const maxAge = 9000
// The slow testnet sample finished within 4.8s, so later callers start their own read after 5s.
const INDEX_PENDING_REUSE_MS = 5_000
const indexReadCache = <T>(remember = false) =>
  new ReadCache<T>(maxAge, undefined, remember, INDEX_PENDING_REUSE_MS)
const poolReads = indexReadCache<Inventory>(true)
const detailReads = indexReadCache<Detail>()
const eventReads = indexReadCache<Events>(true)
const ownerReads = new WeakMap<NonNullable<ReturnType<typeof walletScope>>, ReadCache<Inventory>>()

type InventoryQuery = { page?: number; limit?: number; status?: string; owner?: string }
const inventoryPath = ({ page = 1, limit = 20, status = "all", owner }: InventoryQuery) =>
  `/inventory?${new URLSearchParams({ page: String(page), limit: String(limit), status, ...(owner ? { owner } : {}) })}`
export const inventory = (query: InventoryQuery = {}) => {
  const { owner } = query
  const path = inventoryPath(query)
  if (!owner) return poolReads.read(path, () => get(path))
  const scope = walletScope()
  if (scope?.address !== owner) return Promise.reject(new Error("Wallet changed"))
  let cache = ownerReads.get(scope)
  if (!cache) ownerReads.set(scope, (cache = indexReadCache<Inventory>()))
  return cache.read(path, () => get(path))
}
const POOL = { limit: 1 }
const PULLS = { page: 1, limit: 50 }
export const latestPool = () => poolReads.latest(inventoryPath(POOL))
export const latestPulls = () => eventReads.latest(eventsPath(PULLS))
/** Reads what Gacha and Market show first, so a press finds it in memory. Public data only. */
export function warmIndex() {
  for (const read of [inventory(POOL), events(PULLS)]) read.catch(() => {}) // The page reports its own failure.
}
export const assetBySerial = (serial: number, reuse = true) => {
  const path = `/assets/${serial}`
  return detailReads.read(path, () => get(path), reuse)
}
const eventsPath = ({ page = 1, limit = 20 }) =>
  `/events?${new URLSearchParams({ page: String(page), limit: String(limit) })}`
export const events = (query: { page?: number; limit?: number } = {}) => {
  const path = eventsPath(query)
  return eventReads.read(path, () => get(path))
}
export function invalidateIndex() {
  poolReads.clear()
  detailReads.clear()
  eventReads.clear()
  const scope = walletScope()
  if (scope) ownerReads.delete(scope)
}
export async function refresh({
  force = false,
  signal,
}: { force?: boolean; signal?: AbortSignal } = {}) {
  try {
    return await request<{ result?: { skipped?: boolean | string } }>(
      "/refresh" + (force ? "?force=1" : ""),
      {
        method: "POST",
        signal,
      },
    )
  } finally {
    invalidateIndex()
  }
}

// The Worker owns updates. While it is running, reread the snapshot without starting another run.
export function indexPoll(reload: () => void, signal: AbortSignal) {
  let attempts = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  signal.addEventListener("abort", () => clearTimeout(timer), { once: true })
  return ({ running, refreshing }: IndexStatus) => {
    clearTimeout(timer)
    if (!running && !refreshing) attempts = 0
    else if (!signal.aborted && attempts < 6) {
      attempts++
      timer = setTimeout(reload, 10_000)
    }
  }
}

export async function refreshAfterDraw(lifetime: AbortSignal, readLists: () => void) {
  const deadline = new AbortController()
  const timeout = setTimeout(() => deadline.abort(), 30_000)
  const signal = AbortSignal.any([lifetime, deadline.signal])
  let deferred = false
  try {
    while (!signal.aborted) {
      const { result } = await refresh({ force: true, signal })
      const delay =
        result && "retryAfterMs" in result
          ? result.retryAfterMs
          : result?.skipped === true
            ? 1000
            : null
      if (signal.aborted || typeof delay !== "number" || !Number.isFinite(delay) || delay < 1)
        return
      if (!deferred) {
        deferred = true
        readLists()
      }
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer)
          signal.removeEventListener("abort", done)
          resolve()
        }
        const timer = setTimeout(done, delay)
        if (signal.aborted) done()
        else signal.addEventListener("abort", done, { once: true })
      })
    }
  } finally {
    clearTimeout(timeout)
    if (!lifetime.aborted) {
      if (deadline.signal.aborted) invalidateIndex()
      readLists()
    }
  }
}
