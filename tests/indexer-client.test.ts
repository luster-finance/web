import { describe, expect, test } from "bun:test"

import { IndexerError, httpIndexer, readAll } from "../worker/indexer/client.ts"

function recorder(answer: (url: URL, init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: URL; headers: Headers }[] = []
  const fake = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : input)
    calls.push({ url, headers: new Headers(init.headers) })
    return answer(url, init)
  }) as typeof fetch
  return { calls, fake }
}
const caught = (call: Promise<unknown>) =>
  call.then(
    () => null,
    (error: unknown) => error,
  )
const snapshot = (data: unknown, cursor = 7) =>
  Response.json({ head: { slot: 10, hash: "h" }, finalized: null, cursor, data })

describe("indexer client", () => {
  test("reads typed snapshots from the documented routes", async () => {
    const { calls, fake } = recorder(() => snapshot({ items: [], next: null }))
    const indexer = httpIndexer({
      url: "http://indexer.internal:8080/",
      token: "secret",
      fetch: fake,
    })
    await indexer.pool("POOL")
    await indexer.odds("POOL")
    await indexer.prizes("POOL", { limit: 100, after: "x" })
    await indexer.draws("POOL")
    await indexer.recentDraws(8)
    await indexer.market()
    await indexer.listings({ collection: "COL", mint: "MINT" }, { limit: 100 })
    await indexer.offers({ asset: "ASSET" })
    await indexer.sales({ wallet: "WALLET" })
    await indexer.priceHistory("ASSET", "MINT")
    await indexer.activity("WALLET", { limit: 20 })
    expect(calls.map((c) => c.url.pathname + c.url.search)).toEqual([
      "/v1/pools/POOL",
      "/v1/pools/POOL/odds",
      "/v1/pools/POOL/prizes?limit=100&after=x",
      "/v1/pools/POOL/draws",
      "/v1/recent-draws?limit=8",
      "/v1/market",
      "/v1/listings?collection=COL&mint=MINT&limit=100",
      "/v1/offers?asset=ASSET",
      "/v1/sales?wallet=WALLET",
      "/v1/price-history/coin/ASSET?mint=MINT",
      "/v1/users/WALLET/activity?limit=20",
    ])
    // The token stays between the Worker and the indexer.
    for (const call of calls) expect(call.headers.get("authorization")).toBe("Bearer secret")
  })

  test("an unknown prize is null; other failures say why", async () => {
    const missing = httpIndexer({
      url: "http://i",
      fetch: recorder(() => Response.json({ error: "Unknown entity" }, { status: 404 })).fake,
    })
    expect(await missing.prize("nope")).toBeNull()
    expect(await caught(missing.pool("nope"))).toMatchObject({ status: 404 })

    const behind = httpIndexer({
      url: "http://i",
      fetch: recorder(() =>
        Response.json({ error: "Index catching up or disconnected" }, { status: 503 }),
      ).fake,
    })
    const error = await behind.market().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(IndexerError)
    expect(error).toMatchObject({ status: 503, message: "Index catching up or disconnected" })

    const down = httpIndexer({
      url: "http://i",
      fetch: (() => Promise.reject(new TypeError("connection refused"))) as unknown as typeof fetch,
    })
    expect(await caught(down.market())).toMatchObject({ status: 0 })
    const garbage = httpIndexer({
      url: "http://i",
      fetch: recorder(() => new Response("<html>")).fake,
    })
    expect(await caught(garbage.market())).toMatchObject({ status: 502 })
  })

  test("the stream resumes from Last-Event-ID or a cursor, and starts at the tail without either", async () => {
    const { calls, fake } = recorder(
      () => new Response("", { headers: { "content-type": "text/event-stream" } }),
    )
    const indexer = httpIndexer({ url: "http://i", fetch: fake })
    await indexer.stream({ cursor: "41" })
    await indexer.stream({ cursor: "41", lastEventId: "57" })
    await indexer.stream({})
    expect(calls.map((c) => c.url.pathname + c.url.search)).toEqual([
      "/v1/stream?cursor=41",
      "/v1/stream?cursor=41",
      "/v1/stream",
    ])
    expect(calls.map((c) => c.headers.get("last-event-id"))).toEqual([null, "57", null])
    expect(calls[0].headers.get("accept")).toBe("text/event-stream")
  })

  test("readAll follows `next` until the list ends or the page cap is reached", async () => {
    const pages: Record<string, { items: number[]; next: string | null }> = {
      "": { items: [1, 2], next: "2" },
      "2": { items: [3, 4], next: "4" },
      "4": { items: [5], next: null },
    }
    const seen: (string | undefined)[] = []
    const read = (paging: { limit?: number; after?: string }) => {
      seen.push(paging.after)
      return Promise.resolve({
        head: null,
        finalized: null,
        cursor: 10 + seen.length,
        data: pages[paging.after ?? ""],
      })
    }
    expect(await readAll(read)).toMatchObject({ data: [1, 2, 3, 4, 5], cursor: 11 })
    expect(seen).toEqual([undefined, "2", "4"])
    expect((await readAll(read, 2)).data).toEqual([1, 2, 3, 4])
  })
})
