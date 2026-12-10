// Marketplace reads (/api/market/*) for the Demo Collection collection, composed from the indexer. Each route is one
// request for the page: the Worker fans out to the indexer and returns what the view draws. SOL orders only.
import type {
  ActivityView,
  CoinMarket,
  ListingView,
  MarketOverview,
  MarketPolicy,
  OfferView,
  SaleView,
  WalletMarket,
} from "../../src/market/types"
import { IndexerError, readAll, type Indexer } from "../indexer/client.ts"
import {
  NATIVE_MINT,
  type Listing,
  type MarketConfig,
  type Offer,
  type Sale,
  type WalletActivity,
} from "../indexer/model.ts"
import { Invalid, NotFound } from "../inventory/api.ts"
import { SIZE } from "../inventory/indexer.ts"
import { unavailable, type InventoryAddresses } from "../inventory/live.ts"

const isAddress = (s: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s)
// Compares u64 decimal strings without losing digits.
const byPrice = (x: { price: string }, y: { price: string }) =>
  x.price.length - y.price.length || (x.price < y.price ? -1 : x.price > y.price ? 1 : 0)

/** Null while trading is off for this deployment (`program` is null) or the market is not initialized. */
export const policyView = (
  config: MarketConfig | null,
  program: string | null,
  a: InventoryAddresses,
): MarketPolicy | null =>
  config && program
    ? {
        program,
        collection: a.collection,
        treasury: config.treasury,
        feeBps: config.feeBps,
        paused: config.paused,
      }
    : null

/** `now` is Unix seconds. Callers decide which orders to show; this only shapes one. */
export function listingView(
  a: InventoryAddresses,
  listing: Listing,
  now: number,
): ListingView | null {
  const serial = a.serialOf.get(listing.asset)
  if (!serial || listing.mint !== NATIVE_MINT) return null
  const expiry = Number(listing.expiry)
  return {
    order: listing.id,
    serial,
    asset: listing.asset,
    seller: listing.seller,
    price: listing.price,
    minProceeds: listing.minProceeds,
    expiry,
    expired: expiry <= now,
  }
}
export function offerView(a: InventoryAddresses, offer: Offer, now: number): OfferView | null {
  const serial = offer.asset ? a.serialOf.get(offer.asset) : undefined
  if (!serial || offer.collectionBid || offer.mint !== NATIVE_MINT) return null
  const expiry = Number(offer.expiry)
  return {
    order: offer.id,
    serial,
    asset: offer.asset!,
    buyer: offer.buyer,
    price: offer.price,
    expiry,
    nonce: offer.nonce,
    expired: expiry <= now,
  }
}
/**
 * Offers of `wallet` that still hold SOL, from its activity in chain order: made and neither accepted nor
 * cancelled since. Expiry alone refunds nothing, so an expired offer stays in this set until it is cancelled.
 */
export function unsettledOffers(rows: WalletActivity[], wallet: string) {
  const open = new Set<string>()
  for (const row of rows) {
    if (row.kind === "OfferMade" && row.buyer === wallet) open.add(row.order)
    else if (["OfferCancelled", "OfferAccepted", "Sold"].includes(row.kind)) open.delete(row.order)
  }
  return [...open]
}
/** Runs `task` over `items`, a few at a time, keeping their order. */
async function each<T, R>(items: T[], task: (item: T) => Promise<R>, width = 8) {
  const out: R[] = []
  for (let i = 0; i < items.length; i += width)
    out.push(...(await Promise.all(items.slice(i, i + width).map(task))))
  return out
}
export function saleView(a: InventoryAddresses, sale: Sale): SaleView | null {
  const serial = a.serialOf.get(sale.asset)
  if (!serial || sale.mint !== NATIVE_MINT) return null
  return {
    id: sale.id,
    serial,
    seller: sale.seller,
    buyer: sale.buyer,
    price: sale.price,
    fee: sale.fee,
    royalty: sale.royalty,
    time: Number(sale.timestamp),
    signature: sale.signature,
  }
}
/**
 * One wallet's trade history, newest first. An accepted offer emits OfferAccepted and Sold: only the sale is
 * kept. Sales carry their price and time; the other events do not record them.
 */
export function activityView(
  a: InventoryAddresses,
  wallet: string,
  rows: WalletActivity[],
  sales: Sale[],
): ActivityView[] {
  const sale = new Map(sales.map((s) => [s.id, s]))
  const out: ActivityView[] = []
  for (const row of rows) {
    if (row.kind === "OfferAccepted" || row.kind === "ConfigUpdated") continue
    const serial = row.asset ? a.serialOf.get(row.asset) : undefined
    if (row.asset && !serial) continue
    const settled = row.kind === "Sold" ? sale.get(row.id) : undefined
    if (settled && settled.mint !== NATIVE_MINT) continue
    out.push({
      id: row.id,
      kind: row.kind,
      serial: serial ?? null,
      role: row.buyer === wallet ? "buyer" : "seller",
      signature: row.signature,
      slot: row.slot,
      ...(settled ? { price: settled.price, time: Number(settled.timestamp) } : {}),
    })
  }
  return out.reverse()
}
const present = <T>(items: (T | null)[]) => items.filter((item): item is T => item !== null)

export async function handleMarket(
  request: Request,
  indexer: Indexer,
  a: InventoryAddresses,
  program: string | null,
  at = Date.now(),
): Promise<{ status: number; body: unknown }> {
  const now = Math.floor(at / 1000)
  const route = new URL(request.url).pathname.replace(/^\/api\/market/, "")
  if (request.method !== "GET") throw new NotFound("Not found")
  try {
    if (route === "/overview") {
      const [config, listings] = await Promise.all([
        indexer.market(),
        readAll((paging) =>
          indexer.listings({ collection: a.collection, mint: NATIVE_MINT }, paging),
        ),
      ])
      const body: MarketOverview = {
        cursor: Math.min(config.cursor, listings.cursor),
        policy: policyView(config.data, program, a),
        listings: present(listings.data.map((l) => listingView(a, l, now))).sort(byPrice),
      }
      return { status: 200, body }
    }

    const coin = /^\/coins\/(\d{1,3})$/.exec(route)
    if (coin) {
      const serial = Number(coin[1])
      if (serial < 1 || serial > SIZE) throw new NotFound("No such serial")
      const asset = a.assets[serial - 1]
      const [config, offers, history, prize] = await Promise.all([
        indexer.market(),
        readAll((paging) => indexer.offers({ asset }, paging), Infinity),
        readAll(async (paging) => {
          const page = await indexer.priceHistory(asset, NATIVE_MINT, paging)
          return { ...page, data: page.data.sales }
        }, 5),
        indexer.prize(asset),
      ])
      // A listed coin is owned by its listing account. Reading that account's order directly also finds a
      // listing the public list leaves out (paused market, expired), which its seller must still delist.
      const pool = prize?.data.declaredValue != null ? await indexer.pool(prize.data.pool) : null
      const holder = prize?.data.owner
      const escrow = holder && holder !== a.pool ? await indexer.listing(holder) : null
      const body: CoinMarket = {
        cursor: Math.min(config.cursor, offers.cursor, history.cursor, escrow?.cursor ?? Infinity),
        policy: policyView(config.data, program, a),
        listing: escrow?.data.asset === asset ? listingView(a, escrow.data, now) : null,
        offers: present(offers.data.map((o) => offerView(a, o, now)))
          .sort(byPrice)
          .reverse(),
        sales: present(history.data.map((s) => saleView(a, s))).reverse(),
        // A declared value is a guide in the machine's own ticket currency; it is shown only when that is SOL.
        declared:
          pool?.data.ticket?.mint === NATIVE_MINT ? (prize?.data.declaredValue ?? null) : null,
      }
      return { status: 200, body }
    }

    const user = /^\/users\/([^/]+)$/.exec(route)
    if (user) {
      const wallet = user[1]
      if (!isAddress(wallet)) throw new Invalid("wallet must be a Solana address")
      const [config, activity, sales, prizes] = await Promise.all([
        indexer.market(),
        // The whole history: an order from long ago can still hold a coin or SOL.
        readAll((paging) => indexer.activity(wallet, paging), Infinity),
        readAll((paging) => indexer.sales({ wallet }, paging)),
        readAll((paging) => indexer.prizes(a.pool, paging), 2),
      ])
      // The wallet's own orders come from its activity, not from the public lists: those leave out paused
      // and expired orders, and expiry alone returns nothing. A listing is unsettled while its account still
      // owns the coin; an offer while it was neither accepted nor cancelled.
      const listed = new Set(
        activity.data.filter((x) => x.kind === "Listed" && x.seller === wallet).map((x) => x.order),
      )
      const escrowed = prizes.data.filter((p) => p.owner && listed.has(p.owner))
      const [listings, made] = await Promise.all([
        each(escrowed, (p) => indexer.listing(p.owner!)),
        each(unsettledOffers(activity.data, wallet), (order) => indexer.offer(order)),
      ])
      const mine = present(listings.map((l) => l && listingView(a, l.data, now)))
      // Offers are read per coin this wallet can sell (held or listed), each list to its end, so an offer is
      // found however many orders the rest of the market holds.
      const sellable = [
        ...prizes.data.filter((p) => p.owner === wallet).map((p) => p.id),
        ...mine.map((l) => l.asset),
      ]
      const received = await each(sellable, (asset) =>
        readAll((paging) => indexer.offers({ asset }, paging), Infinity),
      )
      const body: WalletMarket = {
        cursor: Math.min(
          config.cursor,
          activity.cursor,
          sales.cursor,
          prizes.cursor,
          ...[...listings, ...made, ...received].map((x) => x?.cursor ?? Infinity),
        ),
        policy: policyView(config.data, program, a),
        listings: mine.sort((x, y) => x.serial - y.serial),
        made: present(made.map((o) => o && offerView(a, o.data, now))),
        received: present(received.flatMap((r) => r.data).map((o) => offerView(a, o, now)))
          .filter((o) => o.buyer !== wallet)
          .sort(byPrice)
          .reverse(),
        activity: activityView(a, wallet, activity.data, sales.data).slice(0, 50),
      }
      return { status: 200, body }
    }
  } catch (error) {
    if (error instanceof IndexerError) return unavailable(error)
    throw error
  }
  throw new NotFound("Not found")
}
