// Server-side client for the Luster indexer (luster-finance/contracts `indexer/`): typed HTTP reads and the
// resumable SSE feed. Only the Worker talks to the indexer; its origin and token never reach the browser.
import type {
  Draw,
  Listing,
  MarketConfig,
  Offer,
  Page,
  Pool,
  PriceHistory,
  Prize,
  Sale,
  Snapshot,
  TierOdds,
  WalletActivity,
} from "./model"

export class IndexerError extends Error {
  constructor(
    message: string,
    /** 0 when the indexer could not be reached, otherwise its HTTP status (503 while it catches up). */
    readonly status: number,
  ) {
    super(message)
  }
}

export type OrderFilter = Partial<
  Record<"asset" | "collection" | "tier" | "mint" | "design" | "wallet", string>
>
type Paging = { limit?: number; after?: string }

/** Everything the Web API reads from the indexer. Tests and other backends implement this interface. */
export interface Indexer {
  pool(pool: string): Promise<Snapshot<Pool>>
  odds(pool: string): Promise<Snapshot<TierOdds[]>>
  prizes(pool: string, paging?: Paging): Promise<Snapshot<Page<Prize>>>
  prize(asset: string): Promise<Snapshot<Prize> | null>
  draws(pool: string, paging?: Paging): Promise<Snapshot<Page<Draw>>>
  recentDraws(limit?: number): Promise<Snapshot<Draw[]>>
  market(): Promise<Snapshot<MarketConfig | null>>
  /** One order by its address, whatever its state. The public lists leave out paused and expired orders. */
  listing(order: string): Promise<Snapshot<Listing> | null>
  offer(order: string): Promise<Snapshot<Offer> | null>
  listings(filter?: OrderFilter, paging?: Paging): Promise<Snapshot<Page<Listing>>>
  offers(filter?: OrderFilter, paging?: Paging): Promise<Snapshot<Page<Offer>>>
  sales(filter?: OrderFilter, paging?: Paging): Promise<Snapshot<Page<Sale>>>
  priceHistory(asset: string, mint: string, paging?: Paging): Promise<Snapshot<PriceHistory>>
  activity(wallet: string, paging?: Paging): Promise<Snapshot<Page<WalletActivity>>>
  /**
   * Opens the SSE feed. `lastEventId` (the id of the last frame the browser consumed) takes precedence over
   * `cursor`, as on the indexer. Without either the feed starts at the tail.
   */
  stream(
    from: { cursor?: string | null; lastEventId?: string | null },
    signal?: AbortSignal,
  ): Promise<Response>
}

export interface IndexerOptions {
  url: string
  /** Sent as a bearer token when the indexer sits behind an authenticating proxy. */
  token?: string
  fetch?: typeof fetch
  timeoutMs?: number
}

const query = (values: Record<string, string | number | undefined>) => {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(values))
    if (value !== undefined && value !== "") params.set(key, String(value))
  const text = params.toString()
  return text ? "?" + text : ""
}

export function httpIndexer(options: IndexerOptions): Indexer {
  const base = options.url.replace(/\/+$/, "") + "/v1"
  const send = options.fetch ?? fetch
  const headers = (extra: Record<string, string> = {}) => ({
    ...(options.token ? { authorization: "Bearer " + options.token } : {}),
    ...extra,
  })

  async function request(path: string, init: RequestInit) {
    try {
      return await send(base + path, init)
    } catch (error) {
      throw new IndexerError(
        "The indexer could not be reached: " +
          (error instanceof Error ? error.message : String(error)),
        0,
      )
    }
  }
  async function read<T>(path: string): Promise<Snapshot<T>> {
    const response = await request(path, {
      headers: headers({ accept: "application/json" }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 8000),
    })
    let body: unknown = null
    try {
      body = await response.json()
    } catch {}
    if (!response.ok) {
      const reason = body && typeof body === "object" && "error" in body ? String(body.error) : null
      throw new IndexerError(
        reason ?? `The indexer answered HTTP ${response.status}.`,
        response.status,
      )
    }
    if (!body || typeof body !== "object" || !("data" in body) || !("cursor" in body))
      throw new IndexerError("The indexer returned an invalid snapshot.", 502)
    return body as Snapshot<T>
  }
  const id = encodeURIComponent
  async function maybe<T>(path: string) {
    try {
      return await read<T>(path)
    } catch (error) {
      if (error instanceof IndexerError && error.status === 404) return null
      throw error
    }
  }

  return {
    pool: (pool) => read(`/pools/${id(pool)}`),
    odds: (pool) => read(`/pools/${id(pool)}/odds`),
    prizes: (pool, paging = {}) => read(`/pools/${id(pool)}/prizes${query(paging)}`),
    prize: (asset) => maybe(`/prizes/${id(asset)}`),
    listing: (order) => maybe(`/listings/${id(order)}`),
    offer: (order) => maybe(`/offers/${id(order)}`),
    draws: (pool, paging = {}) => read(`/pools/${id(pool)}/draws${query(paging)}`),
    recentDraws: (limit = 10) => read(`/recent-draws${query({ limit })}`),
    market: () => read("/market"),
    listings: (filter = {}, paging = {}) => read(`/listings${query({ ...filter, ...paging })}`),
    offers: (filter = {}, paging = {}) => read(`/offers${query({ ...filter, ...paging })}`),
    sales: (filter = {}, paging = {}) => read(`/sales${query({ ...filter, ...paging })}`),
    priceHistory: (asset, mint, paging = {}) =>
      read(`/price-history/coin/${id(asset)}${query({ mint, ...paging })}`),
    activity: (wallet, paging = {}) => read(`/users/${id(wallet)}/activity${query(paging)}`),
    stream: ({ cursor, lastEventId }, signal) =>
      request(`/stream${query({ cursor: cursor ?? undefined })}`, {
        headers: headers({
          accept: "text/event-stream",
          ...(lastEventId ? { "last-event-id": lastEventId } : {}),
        }),
        signal,
      }),
  }
}

/**
 * Reads every page of a list (the indexer caps a page at 100) up to `maxPages`. Each page is its own snapshot,
 * so return the latest page head and replay from the earliest cursor to catch changes between pages.
 */
export async function readAll<T>(
  page: (paging: Paging) => Promise<Snapshot<Page<T>>>,
  maxPages = 5,
): Promise<Snapshot<T[]>> {
  const items: T[] = []
  let after: string | undefined
  let last: Snapshot<Page<T>> | null = null
  let cursor = Infinity
  for (let i = 0; i < maxPages; i++) {
    last = await page({ limit: 100, after })
    cursor = Math.min(cursor, last.cursor)
    items.push(...last.data.items)
    if (!last.data.next) break
    after = last.data.next
  }
  return { head: last!.head, finalized: last!.finalized, cursor, data: items }
}
