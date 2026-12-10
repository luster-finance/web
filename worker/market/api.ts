// Marketplace reads (/api/market/*) for the Edition V3 collection, composed from the indexer. Each route is one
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
import { Invalid, NotFound } from "../v3/api.ts"
import { SIZE } from "../v3/indexer.ts"
import { unavailable, type V3Addresses } from "../v3/live.ts"

const isAddress = (s: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s)
// Compares u64 decimal strings without losing digits.
const byPrice = (x: { price: string }, y: { price: string }) =>
  x.price.length - y.price.length || (x.price < y.price ? -1 : x.price > y.price ? 1 : 0)

/** Null while trading is off for this deployment (`program` is null) or the market is not initialized. */
export const policyView = (
  config: MarketConfig | null,
  program: string | null,
  a: V3Addresses,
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

export function listingView(a: V3Addresses, listing: Listing): ListingView | null {
  const serial = a.serialOf.get(listing.asset)
  if (!serial || listing.mint !== NATIVE_MINT || listing.status !== "open") return null
  return {
    order: listing.id,
    serial,
    asset: listing.asset,
    seller: listing.seller,
    price: listing.price,
    minProceeds: listing.minProceeds,
    expiry: Number(listing.expiry),
  }
}
export function offerView(a: V3Addresses, offer: Offer): OfferView | null {
  const serial = offer.asset ? a.serialOf.get(offer.asset) : undefined
  if (!serial || offer.collectionBid || offer.mint !== NATIVE_MINT || offer.status !== "open")
    return null
  return {
    order: offer.id,
    serial,
    asset: offer.asset!,
    buyer: offer.buyer,
    price: offer.price,
    expiry: Number(offer.expiry),
    nonce: offer.nonce,
  }
}
export function saleView(a: V3Addresses, sale: Sale): SaleView | null {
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
  a: V3Addresses,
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
  a: V3Addresses,
  program: string | null,
): Promise<{ status: number; body: unknown }> {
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
        listings: present(listings.data.map((l) => listingView(a, l))).sort(byPrice),
      }
      return { status: 200, body }
    }

    const coin = /^\/coins\/(\d{1,3})$/.exec(route)
    if (coin) {
      const serial = Number(coin[1])
      if (serial < 1 || serial > SIZE) throw new NotFound("No such serial")
      const asset = a.assets[serial - 1]
      const [config, listings, offers, history, prize, pool] = await Promise.all([
        indexer.market(),
        indexer.listings({ asset }),
        readAll((paging) => indexer.offers({ asset }, paging), 2),
        readAll(async (paging) => {
          const page = await indexer.priceHistory(asset, NATIVE_MINT, paging)
          return { ...page, data: page.data.sales }
        }, 5),
        indexer.prize(asset),
        indexer.pool(a.pool),
      ])
      const body: CoinMarket = {
        cursor: Math.min(config.cursor, listings.cursor, offers.cursor, history.cursor),
        policy: policyView(config.data, program, a),
        listing: present(listings.data.items.map((l) => listingView(a, l)))[0] ?? null,
        offers: present(offers.data.map((o) => offerView(a, o)))
          .sort(byPrice)
          .reverse(),
        sales: present(history.data.map((s) => saleView(a, s))).reverse(),
        // A declared value is a guide in the machine's own ticket currency; it is shown only when that is SOL.
        declared:
          pool.data.ticket?.mint === NATIVE_MINT ? (prize?.data.declaredValue ?? null) : null,
      }
      return { status: 200, body }
    }

    const user = /^\/users\/([^/]+)$/.exec(route)
    if (user) {
      const wallet = user[1]
      if (!isAddress(wallet)) throw new Invalid("wallet must be a Solana address")
      const [config, listings, made, open, activity, sales, prizes] = await Promise.all([
        indexer.market(),
        readAll((paging) => indexer.listings({ wallet }, paging), 2),
        readAll((paging) => indexer.offers({ wallet }, paging), 2),
        readAll((paging) => indexer.offers({}, paging)),
        readAll((paging) => indexer.activity(wallet, paging)),
        readAll((paging) => indexer.sales({ wallet }, paging)),
        readAll((paging) => indexer.prizes(a.pool, paging), 2),
      ])
      const mine = present(listings.data.map((l) => listingView(a, l)))
      // Coins this wallet can sell: the ones it holds and the ones its listings escrow.
      const sellable = new Set([
        ...prizes.data.filter((p) => p.owner === wallet).map((p) => p.id),
        ...mine.map((l) => l.asset),
      ])
      const body: WalletMarket = {
        cursor: Math.min(
          config.cursor,
          listings.cursor,
          made.cursor,
          open.cursor,
          activity.cursor,
          sales.cursor,
          prizes.cursor,
        ),
        policy: policyView(config.data, program, a),
        listings: mine.sort((x, y) => x.serial - y.serial),
        made: present(made.data.map((o) => offerView(a, o))),
        received: present(open.data.map((o) => offerView(a, o)))
          .filter((o) => sellable.has(o.asset) && o.buyer !== wallet)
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
