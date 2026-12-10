import { beforeAll, describe, expect, test } from "bun:test"

import { machineOdds } from "../src/gacha/machine-odds.ts"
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
import { inventoryConfig } from "../worker/inventory/api.ts"
import { addresses } from "../worker/inventory/indexer.ts"
import { handleLiveInventory, type InventoryAddresses } from "../worker/inventory/live.ts"
import { handleStream } from "../worker/live/stream.ts"
import { handleMarket } from "../worker/market/api.ts"

const ALICE = "A1iceA1iceA1iceA1iceA1iceA1iceA1iceA1iceA1ic"
const BOB = "BobBobBobBobBobBobBobBobBobBobBobBobBobBobBo"
const PROGRAM = "3cRDTSe3vLkKkGvfG9Rid8cTsPh5kFT6JzAaYCGgH6m4"
const USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"
let a: InventoryAddresses
beforeAll(async () => {
  a = await addresses(inventoryConfig({}))
})

interface World {
  tiers: { id: string; pool: string; weight: number; remaining: number }[]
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
    tiers: [{ id: a.pool + ":uniform", pool: a.pool, weight: 1, remaining: 96 }],
    cursor: 500,
    pool: {
      id: a.pool,
      kind: "inventory",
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
      act("0002", "Listed", a.assets[2], null, ALICE, listed),
      act("0003", "OfferMade", a.assets[3], ALICE, null, "o3"),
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
  order = "order",
): WalletActivity => ({
  id,
  slot: 77,
  signature: "sig" + id,
  kind,
  order,
  buyer,
  seller,
  asset,
})

/** Every offers query the code under test made, to show which lists it walked. */
const offerQueries: Record<string, string | undefined>[] = []
// Behaves like the indexer: lists are paged by ascending id, and the public order lists leave out orders that
// are not open and every order while the market is paused. Single orders are always readable by address.
function fake(w: World, fail?: IndexerError): Indexer {
  const snap = <T>(data: T, cursor = w.cursor) => {
    if (fail) return Promise.reject(fail)
    return Promise.resolve({ head: { slot: 900, hash: "h" }, finalized: null, cursor, data })
  }
  const page = <T extends { id: string }>(
    items: T[],
    { limit = 50, after = "" }: { limit?: number; after?: string } = {},
  ) => {
    const rest = items.filter((x) => x.id > after).sort((x, y) => (x.id < y.id ? -1 : 1))
    return snap({
      items: rest.slice(0, limit),
      next: rest.length > limit ? rest[limit - 1].id : null,
    })
  }
  const book = <T extends { status: string }>(orders: T[]) =>
    !w.market || w.market.paused ? [] : orders.filter((o) => o.status === "open")
  const match = (item: object, filter: Record<string, string | undefined>) =>
    Object.entries(filter).every(([key, value]) => {
      const row = item as Record<string, unknown>
      return value === undefined
        ? true
        : key === "wallet"
          ? row.buyer === value || row.seller === value
          : row[key] === value
    })
  return {
    pool: () => snap(w.pool, w.cursor - 1),
    odds: () =>
      snap(
        w.tiers.map((t) => ({
          ...t,
          numerator: t.remaining ? t.weight : 0,
          denominator: w.tiers.reduce((n, x) => n + (x.remaining ? x.weight : 0), 0),
        })),
      ),
    prizes: (_pool, paging) => page(w.prizes, { ...paging, limit: paging?.limit ?? 100 }),
    prize: async (asset) => {
      const prize = w.prizes.find((p) => p.id === asset)
      return prize ? snap(prize) : null
    },
    draws: (_pool, paging) => page(w.draws, paging),
    recentDraws: () => snap([...w.draws].reverse()),
    market: () => snap(w.market),
    listing: async (order) => {
      const listing = w.listings.find((l) => l.id === order)
      return listing ? snap(listing) : null
    },
    offer: async (order) => {
      const offer = w.offers.find((o) => o.id === order)
      return offer ? snap(offer) : null
    },
    listings: (filter = {}, paging) =>
      page(
        book(w.listings).filter((l) => match(l, filter)),
        paging,
      ),
    offers: (filter = {}, paging) => {
      offerQueries.push(filter)
      return page(
        book(w.offers).filter((o) => match(o, filter)),
        paging,
      )
    },
    sales: (filter = {}, paging) =>
      page(
        w.sales.filter((s) => match(s, filter)),
        paging,
      ),
    priceHistory: (asset, mint) =>
      snap({
        sales: {
          items: w.sales.filter((s) => s.asset === asset && s.mint === mint),
          next: null,
        },
        references: [],
        nextReference: null,
      }),
    activity: (wallet, paging) =>
      page(
        w.activity.filter((x) => x.buyer === wallet || x.seller === wallet),
        paging,
      ),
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

describe("the inventory read API answered from the indexer", () => {
  test("inventory keeps the D1 contract and adds the live cursor", async () => {
    const { status, body } = await handleLiveInventory(
      get("/api/inventory?limit=2&page=2&owner=" + ALICE),
      fake(world()),
      a,
      { trading: true },
      1234,
    )
    expect(status).toBe(200)
    const data = body as Json
    expect(data).toMatchObject({
      edition: "Demo",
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

    const mine = await handleLiveInventory(get("/api/inventory?owner=" + ALICE), fake(world()), a, {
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
      uri: "https://testnet.luster.finance/inventory/01.json",
      metadata: { name: "Theron Owl #01" },
    })
    expect((mine.body as Json).index.live.trading).toBe(false)
    const escrow = await handleLiveInventory(
      get("/api/inventory?status=escrow&limit=50"),
      fake(world()),
      a,
      {
        trading: false,
      },
    )
    expect((escrow.body as Json).total).toBe(96)
  })

  test("a coin's history is its sales, newest first, then the draw that awarded it", async () => {
    const { body } = await handleLiveInventory(get("/api/assets/1"), fake(world()), a, {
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
    const pooled = await handleLiveInventory(get("/api/assets/50"), fake(world()), a, {
      trading: true,
    })
    expect((pooled.body as Json).asset.inEscrow).toBe(true)
    expect((pooled.body as Json).history).toEqual([])
  })

  test("recent pulls are the pool's settled draws, newest first", async () => {
    const { body } = await handleLiveInventory(get("/api/events?limit=50"), fake(world()), a, {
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
    const refresh = await handleLiveInventory(
      get("/api/refresh?force=1", { method: "POST" }),
      fake(world()),
      a,
      { trading: true },
    )
    expect(refresh.body).toMatchObject({ result: { skipped: "live" } })
    expect(
      await failure(
        handleLiveInventory(get("/api/inventory?limit=500"), fake(world()), a, { trading: true }),
      ),
    ).toContain("limit")
    expect(
      await failure(
        handleLiveInventory(get("/api/assets/101"), fake(world()), a, { trading: true }),
      ),
    ).toContain("No such serial")
    const behind = await handleLiveInventory(
      get("/api/inventory"),
      fake(world(), new IndexerError("Index catching up or disconnected", 503)),
      a,
      { trading: true },
    )
    expect(behind).toMatchObject({ status: 503, body: { code: "upstream" } })
    const down = await handleLiveInventory(
      get("/api/assets/1"),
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

describe("orders that still hold a coin or SOL", () => {
  const read = async (w: World, path: string, at = Date.now()) =>
    (await handleMarket(get(path), fake(w), a, PROGRAM, at)).body
  const LISTED = "ListingPdaOfSerial3ListingPdaOfSerial3Listin"

  test("a paused market hides the books but not the wallet's own orders", async () => {
    const w = world()
    w.market!.paused = true
    expect(((await read(w, "/api/market/overview")) as MarketOverview).listings).toEqual([])
    const mine = (await read(w, "/api/market/users/" + ALICE)) as WalletMarket
    expect(mine.policy).toMatchObject({ paused: true })
    expect(mine.listings.map((l) => [l.serial, l.expired])).toEqual([[3, false]])
    expect(mine.made.map((o) => [o.order, o.expired])).toEqual([["o3", false]])
    // Nothing can be accepted while paused, and the indexer lists no offers.
    expect(mine.received).toEqual([])
    // The seller's coin sheet still finds the listing, so it can offer Delist.
    expect(((await read(w, "/api/market/coins/3")) as CoinMarket).listing).toMatchObject({
      order: LISTED,
      seller: ALICE,
    })
  })

  test("expiry returns nothing: an expired order stays until it is delisted or cancelled", async () => {
    const w = world()
    const now = 2_000_000_100_000
    // The indexer marks both expired once the clock passes; the coin and the SOL are still in escrow.
    w.listings[0].status = "expired"
    w.offers.find((o) => o.id === "o3")!.status = "expired"
    expect(((await read(w, "/api/market/overview", now)) as MarketOverview).listings).toEqual([])
    let mine = (await read(w, "/api/market/users/" + ALICE, now)) as WalletMarket
    expect(mine.listings.map((l) => [l.serial, l.expired])).toEqual([[3, true]])
    expect(mine.made.map((o) => [o.order, o.expired, o.nonce])).toEqual([["o3", true, "42"]])
    expect(((await read(w, "/api/market/coins/3", now)) as CoinMarket).listing).toMatchObject({
      expired: true,
    })

    // Delisting moves the coin back to the seller; cancelling closes the offer.
    w.prizes[2].owner = ALICE
    w.activity.push(
      act("0005", "Delisted", a.assets[2], null, ALICE, LISTED),
      act("0006", "OfferCancelled", a.assets[3], ALICE, null, "o3"),
    )
    mine = (await read(w, "/api/market/users/" + ALICE, now)) as WalletMarket
    expect(mine.listings).toEqual([])
    expect(mine.made).toEqual([])
    expect(((await read(w, "/api/market/coins/3", now)) as CoinMarket).listing).toBeNull()
  })

  test("an order account that is reused shows its latest lifecycle only", async () => {
    const w = world()
    // o3 was made and cancelled once before the offer that is open now.
    w.activity.unshift(
      act("0000a", "OfferMade", a.assets[3], ALICE, null, "o3"),
      act("0000b", "OfferCancelled", a.assets[3], ALICE, null, "o3"),
    )
    const mine = (await read(w, "/api/market/users/" + ALICE)) as WalletMarket
    expect(mine.made.map((o) => o.order)).toEqual(["o3"])
    // An accepted offer is settled, not outstanding.
    w.activity.push(act("0007", "OfferAccepted", a.assets[3], ALICE, BOB, "o3"))
    expect(((await read(w, "/api/market/users/" + ALICE)) as WalletMarket).made).toEqual([])
  })

  test("received offers are read per coin, past any number of unrelated orders", async () => {
    const w = world()
    // 600 offers on coins this wallet has nothing to do with, all sorting before the one that matters.
    for (let i = 0; i < 600; i++)
      w.offers.push(offer("a" + String(i).padStart(4, "0"), BOB, a.assets[50 + (i % 40)], "1000"))
    // And more than ten pages of offers on her own coin.
    for (let i = 0; i < 1030; i++)
      w.offers.push(offer("z" + String(i).padStart(4, "0"), BOB, a.assets[1], String(2000 + i)))
    offerQueries.length = 0
    const mine = (await read(w, "/api/market/users/" + ALICE)) as WalletMarket
    const coin = (await read(w, "/api/market/coins/2")) as CoinMarket
    expect(coin.offers).toHaveLength(1030)
    expect(mine.received).toHaveLength(1032)
    expect(mine.received[0]).toMatchObject({ order: "o2", serial: 3 })
    expect(mine.received.filter((o) => o.serial === 2)).toHaveLength(1030)
    expect(mine.received.at(-1)).toMatchObject({ order: "z0000", price: "2000" })
    // Every list walked was one coin's: nothing depends on where an offer sorts in the whole market.
    expect(offerQueries.length).toBeGreaterThan(0)
    expect(offerQueries.every((q) => !!q.asset)).toBe(true)
    expect(new Set(offerQueries.map((q) => q.asset))).toEqual(
      new Set([a.assets[0], a.assets[1], a.assets[2]]),
    )
  })
})

describe("what the machine publishes", () => {
  test("inventory carries the pool's tiers, odds, declared values and ticket currency", async () => {
    const w = world()
    w.pool.ticket = { mint: NATIVE_MINT, amount: "100000000" }
    w.tiers = [
      { id: a.pool + ":0", pool: a.pool, weight: 90, remaining: 95 },
      { id: a.pool + ":3", pool: a.pool, weight: 10, remaining: 1 },
    ]
    w.prizes[99].tier = a.pool + ":3"
    w.prizes[99].declaredValue = "5000000000"
    const { body } = await handleLiveInventory(get("/api/inventory?limit=1"), fake(w), a, {
      trading: true,
    })
    const machine = (body as Json).index.machine
    expect(machine.ticket).toEqual({ mint: NATIVE_MINT, amount: "100000000" })
    expect(machine.tiers).toEqual([
      { id: a.pool + ":0", weight: 90, remaining: 95, numerator: 90, denominator: 100 },
      { id: a.pool + ":3", weight: 10, remaining: 1, numerator: 10, denominator: 100 },
    ])
    expect(machine.prizes).toHaveLength(100)
    expect(machine.prizes[99]).toEqual({ serial: 100, tier: a.pool + ":3", declared: "5000000000" })
    expect(machine.prizes[0]).toEqual({ serial: 1, tier: a.pool + ":uniform", declared: null })
  })

  test("a selected machine has its own pool, currency and positions independent of Edition serials", async () => {
    const w = world()
    const machine = "selected"
    const upstream = fake(w)
    const pool = upstream.pool.bind(upstream)
    const prizes = upstream.prizes.bind(upstream)
    upstream.pool = async (id) => {
      const snapshot = await pool(id)
      return id === machine
        ? {
            ...snapshot,
            data: { ...snapshot.data, kind: "weighted", ticket: { mint: USDC, amount: "10" } },
          }
        : snapshot
    }
    upstream.prizes = async (id, paging) => {
      const snapshot = await prizes(id, paging)
      return id === machine
        ? {
            ...snapshot,
            data: {
              next: null,
              items: [a.assets[1], "another-collection"].map((id, tier) => ({
                ...w.prizes[0],
                id,
                pool: machine,
                tier: machine + ":" + tier,
                serial: 0,
                available: true,
                declaredValue: String((tier + 1) * 1000000),
              })),
            },
          }
        : snapshot
    }
    upstream.odds = async (id) => {
      expect(id).toBe(machine)
      return {
        head: null,
        finalized: null,
        cursor: 1,
        data: [80, 20].map((weight, i) => ({
          id: machine + ":" + i,
          pool: machine,
          remaining: 1,
          weight,
          numerator: weight,
          denominator: 100,
        })),
      }
    }
    const { body } = await handleLiveInventory(get("/api/inventory"), upstream, a, {
      trading: false,
      machine,
    })
    const published = (body as Json).index.machine
    expect(published.ticket.mint).toBe(USDC)
    expect(published.prizes.map((p: { serial: number | null }) => p.serial)).toEqual([2, null])
    const result = machineOdds(published, [])
    expect(result.left).toBe(2)
    expect(result.expected).toBe(1200000)
    expect(result.valueOf(1)).toBeNull()
  })

  test("a coin's history lists SOL sales only", async () => {
    const w = world()
    w.sales.push(
      { ...sale("0002", a.assets[0], ALICE, BOB, "25000000", 1_800_000_100), mint: USDC },
      sale("0003", a.assets[0], BOB, ALICE, "450000000", 1_800_000_200),
    )
    const { body } = await handleLiveInventory(get("/api/assets/1"), fake(w), a, { trading: true })
    // 25 USDC must not read as 0.025 SOL.
    expect(
      (body as Json).history.map((e: { kind: string; price?: string }) => [e.kind, e.price]),
    ).toEqual([
      ["sale", "450000000"],
      ["sale", "400000000"],
      ["transfer", undefined],
    ])
    const coin = (await handleMarket(get("/api/market/coins/1"), fake(w), a, PROGRAM))
      .body as CoinMarket
    expect(coin.sales.map((s) => s.price)).toEqual(["450000000", "400000000"])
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
