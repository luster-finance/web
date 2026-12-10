import { beforeAll, describe, expect, test } from "bun:test"

import { salesHistory } from "../src/market/prices.ts"
import type { CoinMarket, MarketOverview, WalletMarket } from "../src/market/types"
import { IndexerError, type Indexer } from "../worker/indexer/client.ts"
import {
  NATIVE_MINT,
  type Draw,
  type Listing,
  type MarketConfig,
  type Offer,
  type Pool,
  type Prize,
  type Sale,
  type WalletActivity,
} from "../worker/indexer/model.ts"
import { handleStream } from "../worker/live/stream.ts"
import { handleMarket } from "../worker/market/api.ts"
import { v3Config } from "../worker/v3/api.ts"
import { addresses } from "../worker/v3/indexer.ts"
import { handleLiveV3, type V3Addresses } from "../worker/v3/live.ts"

const ALICE = "A1iceA1iceA1iceA1iceA1iceA1iceA1iceA1iceA1ic"
const BOB = "BobBobBobBobBobBobBobBobBobBobBobBobBobBobBo"
const PROGRAM = "3cRDTSe3vLkKkGvfG9Rid8cTsPh5kFT6JzAaYCGgH6m4"
const USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"
let a: V3Addresses
beforeAll(async () => {
  a = await addresses(v3Config({}))
})

interface World {
  cursor: number
  pool: Pool
  prizes: Prize[]
  draws: Draw[]
  market: MarketConfig | null
  listings: Listing[]
  offers: Offer[]
  sales: Sale[]
  activity: WalletActivity[]
}
function world(): World {
  const listed = "ListingPdaOfSerial3ListingPdaOfSerial3Listin"
  const owner = (serial: number) =>
    serial === 1 || serial === 2 ? ALICE : serial === 3 ? listed : serial === 4 ? BOB : a.pool
  return {
    cursor: 500,
    pool: {
      id: a.pool,
      version: "v3",
      capacity: 100,
      seeded: 100,
      requested: 5,
      settled: 4,
      remaining: 96,
      open: true,
      ticket: null,
    },
    prizes: a.assets.map((id, i) => ({
      id,
      pool: a.pool,
      tier: a.pool + ":uniform",
      serial: i + 1,
      name: `Coin ${i + 1}`,
      owner: owner(i + 1),
      available: i + 1 > 4,
    })),
    draws: [1, 2, 3, 4].map((serial) => ({
      id: "receipt" + serial,
      pool: a.pool,
      buyer: serial === 4 ? BOB : ALICE,
      sequence: serial - 1,
      requestId: "00",
      randomness: null,
      status: "settled" as const,
      output: null,
      asset: a.assets[serial - 1],
      payment: { mint: NATIVE_MINT, amount: "0" },
      requestSlot: 10 * serial,
      updatedSlot: 10 * serial + 1,
      signature: "settle" + serial,
    })),
    market: {
      id: "market",
      kind: "ConfigUpdated",
      admin: ALICE,
      treasury: BOB,
      feeBps: 250,
      paused: false,
      paymentMints: [USDC],
    },
    listings: [
      {
        id: listed,
        kind: "Listed",
        order: listed,
        seller: ALICE,
        asset: a.assets[2],
        collection: a.collection,
        design: "design",
        mint: NATIVE_MINT,
        price: "500000000",
        minProceeds: "487500000",
        expiry: "2000000000",
        tier: null,
        status: "open",
      },
    ],
    offers: [
      offer("o1", BOB, a.assets[0], "300000000"),
      offer("o2", BOB, a.assets[2], "1200000000"),
      offer("o3", ALICE, a.assets[3], "90000000"),
      // Not shown: an offer in another currency and a collection-wide bid.
      { ...offer("o4", BOB, a.assets[0], "5"), mint: USDC },
      { ...offer("o5", BOB, a.collection, "7"), collectionBid: true, asset: null },
    ],
    sales: [sale("0001", a.assets[0], BOB, ALICE, "400000000", 1_800_000_000)],
    activity: [
      act("0001", "Sold", a.assets[0], ALICE, BOB),
      act("0002", "Listed", a.assets[2], null, ALICE),
      act("0003", "OfferMade", a.assets[3], ALICE, null),
      act("0004", "OfferAccepted", a.assets[1], ALICE, BOB),
    ],
  }
}
const offer = (id: string, buyer: string, asset: string, price: string): Offer => ({
  id,
  kind: "OfferMade",
  order: id,
  buyer,
  target: asset,
  collectionBid: false,
  mint: NATIVE_MINT,
  price,
  expiry: "2000000000",
  nonce: "42",
  asset,
  collection: null,
  status: "open",
})
const sale = (
  id: string,
  asset: string,
  seller: string,
  buyer: string,
  price: string,
  at: number,
): Sale => ({
  id,
  kind: "Sold",
  order: "order",
  asset,
  collection: "",
  design: "design",
  seller,
  buyer,
  mint: NATIVE_MINT,
  price,
  fee: "0",
  royalty: "0",
  timestamp: String(at),
  slot: 77,
  signature: "sale" + id,
  tier: null,
})
const act = (
  id: string,
  kind: WalletActivity["kind"],
  asset: string,
  buyer: string | null,
  seller: string | null,
): WalletActivity => ({
  id,
  slot: 77,
  signature: "sig" + id,
  kind,
  order: "order",
  buyer,
  seller,
  asset,
})

function fake(w: World, fail?: IndexerError): Indexer {
  const snap = <T>(data: T, cursor = w.cursor) => {
    if (fail) return Promise.reject(fail)
    return Promise.resolve({ head: { slot: 900, hash: "h" }, finalized: null, cursor, data })
  }
  const page = <T>(items: T[]) => snap({ items, next: null })
  const by = <T extends object>(items: T[], filter: Record<string, string | undefined>) =>
    items.filter((item) =>
      Object.entries(filter).every(([key, value]) =>
        value === undefined
          ? true
          : key === "wallet"
            ? "buyer" in item &&
              (item.buyer === value || ("seller" in item && item.seller === value))
            : (item as Record<string, unknown>)[key] === value,
      ),
    )
  return {
    pool: () => snap(w.pool, w.cursor - 1),
    odds: () => snap([]),
    prizes: () => page(w.prizes),
    prize: async (asset) => {
      const prize = w.prizes.find((p) => p.id === asset)
      return prize ? snap(prize) : null
    },
    draws: () => page(w.draws),
    recentDraws: () => snap([...w.draws].reverse()),
    market: () => snap(w.market),
    listings: (filter = {}) =>
      page(
        w.listings.filter(
          (l) =>
            (!filter.asset || l.asset === filter.asset) &&
            (!filter.wallet || l.seller === filter.wallet) &&
            (!filter.collection || l.collection === filter.collection),
        ),
      ),
    offers: (filter = {}) => page(by(w.offers, filter)),
    sales: (filter = {}) =>
      page(
        w.sales.filter(
          (s) =>
            (!filter.asset || s.asset === filter.asset) &&
            (!filter.wallet || s.buyer === filter.wallet || s.seller === filter.wallet),
        ),
      ),
    priceHistory: (asset) =>
      snap({
        sales: { items: w.sales.filter((s) => s.asset === asset), next: null },
        references: [],
        nextReference: null,
      }),
    activity: (wallet) => page(w.activity.filter((x) => x.buyer === wallet || x.seller === wallet)),
    stream: () => Promise.resolve(new Response("id: 1\nevent: update\ndata: {}\n\n")),
  }
}
// Bodies are checked field by field; their exact shape is the API contract under test.
// oxlint-disable-next-line typescript/no-explicit-any
type Json = Record<string, any>
/** The message a call rejects with. */
const failure = (call: Promise<unknown>) =>
  call.then(
    () => "resolved",
    (error: unknown) => (error instanceof Error ? error.message || error.name : String(error)),
  )
const get = (path: string, init?: RequestInit) => new Request("https://site.test" + path, init)

describe("the V3 read API answered from the indexer", () => {
  test("inventory keeps the D1 contract and adds the live cursor", async () => {
    const { status, body } = await handleLiveV3(
      get("/api/v3/inventory?limit=2&page=2&owner=" + ALICE),
      fake(world()),
      a,
      { trading: true },
      1234,
    )
    expect(status).toBe(200)
    const data = body as Json
    expect(data).toMatchObject({
      edition: "V3",
      pool: a.pool,
      collection: a.collection,
      counts: { size: 100, indexed: 100, minted: 100, inEscrow: 96, claimed: 4 },
      page: 2,
      limit: 2,
      total: 2,
      pages: 1,
      items: [],
    })
    // The older cursor of the two reads: the feed then replays anything committed in between.
    expect(data.index).toMatchObject({
      indexedSlot: 900,
      ageMs: 0,
      backlog: 0,
      running: false,
      live: { cursor: 499, trading: true },
    })
    expect(data.index.pool.pending).toBe(1)
    expect(data.index.pool.availableSerials).toHaveLength(96)
    expect(data.index.pool.availableSerials.slice(0, 2)).toEqual([5, 6])

    const mine = await handleLiveV3(get("/api/v3/inventory?owner=" + ALICE), fake(world()), a, {
      trading: false,
    })
    const items = (mine.body as Json).items
    // A listed coin belongs to its listing's escrow, so it is not among the wallet's coins.
    expect(items.map((i: { serial: number }) => i.serial)).toEqual([1, 2])
    expect(items[0]).toMatchObject({
      id: a.assets[0],
      minted: true,
      owner: ALICE,
      inEscrow: false,
      uri: "https://testnet.luster.finance/inventory/v3/01.json",
      metadata: { name: "Theron Owl #01" },
    })
    expect((mine.body as Json).index.live.trading).toBe(false)
    const escrow = await handleLiveV3(
      get("/api/v3/inventory?status=escrow&limit=50"),
      fake(world()),
      a,
      {
        trading: false,
      },
    )
    expect((escrow.body as Json).total).toBe(96)
  })

  test("a coin's history is its sales, newest first, then the draw that awarded it", async () => {
    const { body } = await handleLiveV3(get("/api/v3/assets/1"), fake(world()), a, {
      trading: true,
    })
    const data = body as Json
    expect(data.asset).toMatchObject({ serial: 1, owner: ALICE, inEscrow: false })
    expect(data.history).toEqual([
      {
        signature: "sale0001",
        kind: "sale",
        slot: 77,
        blockTime: 1_800_000_000,
        from: BOB,
        to: ALICE,
        price: "400000000",
      },
      {
        signature: "settle1",
        kind: "transfer",
        slot: 11,
        blockTime: null,
        from: a.pool,
        to: ALICE,
      },
    ])
    const pooled = await handleLiveV3(get("/api/v3/assets/50"), fake(world()), a, { trading: true })
    expect((pooled.body as Json).asset.inEscrow).toBe(true)
    expect((pooled.body as Json).history).toEqual([])
  })

  test("recent pulls are the pool's settled draws, newest first", async () => {
    const { body } = await handleLiveV3(get("/api/v3/events?limit=50"), fake(world()), a, {
      trading: true,
    })
    expect(
      (body as Json).items.map((e: { serials: number[]; kind: string; ok: boolean }) => [
        e.kind,
        e.ok,
        e.serials,
      ]),
    ).toEqual([
      ["settle", true, [4]],
      ["settle", true, [3]],
      ["settle", true, [2]],
      ["settle", true, [1]],
    ])
  })

  test("refresh is a no-op, bad input is rejected and an indexer that is behind answers 503", async () => {
    const refresh = await handleLiveV3(
      get("/api/v3/refresh?force=1", { method: "POST" }),
      fake(world()),
      a,
      { trading: true },
    )
    expect(refresh.body).toMatchObject({ result: { skipped: "live" } })
    expect(
      await failure(
        handleLiveV3(get("/api/v3/inventory?limit=500"), fake(world()), a, { trading: true }),
      ),
    ).toContain("limit")
    expect(
      await failure(handleLiveV3(get("/api/v3/assets/101"), fake(world()), a, { trading: true })),
    ).toContain("No such serial")
    const behind = await handleLiveV3(
      get("/api/v3/inventory"),
      fake(world(), new IndexerError("Index catching up or disconnected", 503)),
      a,
      { trading: true },
    )
    expect(behind).toMatchObject({ status: 503, body: { code: "upstream" } })
    const down = await handleLiveV3(
      get("/api/v3/assets/1"),
      fake(world(), new IndexerError("connection refused", 0)),
      a,
      { trading: true },
    )
    expect(down.status).toBe(502)
  })
})

describe("marketplace reads", () => {
  test("the overview lists the collection's SOL listings with the trading policy", async () => {
    const w = world()
    w.listings.push(
      { ...w.listings[0], id: "cheap", asset: a.assets[1], price: "99999999" },
      // u64 prices compare as numbers, not as text: 1,000,000,000 is more than 500,000,000.
      { ...w.listings[0], id: "dear", asset: a.assets[0], price: "1000000000" },
      { ...w.listings[0], id: "usdc", asset: a.assets[3], mint: USDC },
      { ...w.listings[0], id: "foreign", asset: ALICE },
    )
    const { body } = await handleMarket(get("/api/market/overview"), fake(w), a, PROGRAM)
    const data = body as MarketOverview
    expect(data.policy).toEqual({
      program: PROGRAM,
      collection: a.collection,
      treasury: BOB,
      feeBps: 250,
      paused: false,
    })
    expect(data.listings.map((l) => [l.serial, l.price])).toEqual([
      [2, "99999999"],
      [3, "500000000"],
      [1, "1000000000"],
    ])
    expect(data.listings[1]).toMatchObject({ seller: ALICE, expiry: 2_000_000_000 })
    // Reads work with trading off; the policy that would allow a trade is absent.
    const off = await handleMarket(get("/api/market/overview"), fake(w), a, null)
    expect((off.body as MarketOverview).policy).toBeNull()
    expect((off.body as MarketOverview).listings).toHaveLength(3)
  })

  test("a coin carries its listing, its SOL offers by price, its sales and the chart series", async () => {
    const w = world()
    w.offers.push(offer("o6", ALICE, a.assets[0], "1000000000"))
    w.sales.push(sale("0002", a.assets[0], ALICE, BOB, "450000000", 1_800_000_500))
    const { body } = await handleMarket(get("/api/market/coins/1"), fake(w), a, PROGRAM)
    const data = body as CoinMarket
    expect(data.listing).toBeNull()
    expect(data.offers.map((o) => [o.order, o.price])).toEqual([
      ["o6", "1000000000"],
      ["o1", "300000000"],
    ])
    expect(data.sales.map((s) => s.id)).toEqual(["0002", "0001"])
    expect(data.declared).toBeNull()
    expect(salesHistory(1, data)).toEqual({
      serial: 1,
      currency: "SOL",
      source: "index",
      declared: null,
      points: [
        { time: 1_800_000_000, price: 0.4 },
        { time: 1_800_000_500, price: 0.45 },
      ],
    })
    const listed = await handleMarket(get("/api/market/coins/3"), fake(w), a, PROGRAM)
    expect((listed.body as CoinMarket).listing).toMatchObject({ serial: 3, price: "500000000" })

    // A machine that sells tickets in SOL and declares a value gives the chart its reference line.
    w.pool.ticket = { mint: NATIVE_MINT, amount: "100000000" }
    w.prizes[0].declaredValue = "250000000"
    const declared = await handleMarket(get("/api/market/coins/1"), fake(w), a, PROGRAM)
    expect((declared.body as CoinMarket).declared).toBe("250000000")
    expect(salesHistory(1, declared.body as CoinMarket).declared).toBe(0.25)
    w.pool.ticket = { mint: USDC, amount: "5000000" }
    const other = await handleMarket(get("/api/market/coins/1"), fake(w), a, PROGRAM)
    expect((other.body as CoinMarket).declared).toBeNull()
  })

  test("a wallet sees its listings, the offers it made and received, and its trades", async () => {
    const { body } = await handleMarket(
      get("/api/market/users/" + ALICE),
      fake(world()),
      a,
      PROGRAM,
    )
    const data = body as WalletMarket
    expect(data.listings.map((l) => l.serial)).toEqual([3])
    expect(data.made.map((o) => o.order)).toEqual(["o3"])
    // Offers on a coin she holds (#1) and on the coin her listing escrows (#3), highest first.
    expect(data.received.map((o) => [o.order, o.serial])).toEqual([
      ["o2", 3],
      ["o1", 1],
    ])
    // Newest first; an accepted offer shows as its sale only.
    expect(data.activity).toEqual([
      { id: "0003", kind: "OfferMade", serial: 4, role: "buyer", signature: "sig0003", slot: 77 },
      { id: "0002", kind: "Listed", serial: 3, role: "seller", signature: "sig0002", slot: 77 },
      {
        id: "0001",
        kind: "Sold",
        serial: 1,
        role: "buyer",
        signature: "sig0001",
        slot: 77,
        price: "400000000",
        time: 1_800_000_000,
      },
    ])
    expect(
      await failure(
        handleMarket(get("/api/market/users/not-an-address"), fake(world()), a, PROGRAM),
      ),
    ).toContain("wallet")
    expect(
      await failure(
        handleMarket(get("/api/market/overview", { method: "POST" }), fake(world()), a, PROGRAM),
      ),
    ).toBe("Not found")
  })
})

describe("the live feed proxy", () => {
  test("passes the indexer's frames through and forwards the resume position", async () => {
    const seen: unknown[] = []
    const indexer = {
      ...fake(world()),
      stream: (from: object) => {
        seen.push(from)
        return Promise.resolve(
          new Response('id: 201\nevent: update\ndata: {"cursor":201}\n\n', {
            headers: { "content-type": "text/event-stream" },
          }),
        )
      },
    }
    const response = await handleStream(
      get("/api/live/stream?cursor=150", { headers: { "last-event-id": "200" } }),
      indexer,
    )
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8")
    expect(response.headers.get("cache-control")).toBe("no-cache, no-transform")
    expect(await response.text()).toBe('id: 201\nevent: update\ndata: {"cursor":201}\n\n')
    expect(seen).toEqual([{ cursor: "150", lastEventId: "200" }])
  })

  test("rejects a malformed cursor and answers 503 while the indexer is unavailable", async () => {
    const bad = await handleStream(get("/api/live/stream?cursor=1;drop"), fake(world()))
    expect(bad.status).toBe(400)
    for (const stream of [
      () => Promise.reject(new IndexerError("down", 0)),
      () => Promise.resolve(Response.json({ error: "catching up" }, { status: 503 })),
    ]) {
      const response = await handleStream(get("/api/live/stream"), { ...fake(world()), stream })
      expect(response.status).toBe(503)
      expect(await response.json()).toMatchObject({ code: "upstream" })
    }
  })
})
