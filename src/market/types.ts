// What the marketplace API (/api/market/*, worker/market/api.ts) answers and the pages draw. Shared by the
// Worker and the browser. Prices are decimal strings of lamports: a u64 does not fit a JavaScript number.

/** The market's on-chain policy, as far as a trade needs it. */
export interface MarketPolicy {
  program: string
  collection: string
  treasury: string
  feeBps: number
  paused: boolean
}
export interface ListingView {
  order: string
  serial: number
  asset: string
  seller: string
  price: string
  minProceeds: string
  /** Unix seconds, exclusive. */
  expiry: number
  /** Past its expiry. The coin stays in escrow until someone delists it. */
  expired: boolean
}
export interface OfferView {
  order: string
  serial: number
  asset: string
  buyer: string
  price: string
  expiry: number
  nonce: string
  /** Past its expiry. The SOL stays in escrow until someone cancels the offer. */
  expired: boolean
}
export interface SaleView {
  id: string
  serial: number
  seller: string
  buyer: string
  price: string
  fee: string
  royalty: string
  /** Unix seconds. */
  time: number
  signature: string
}
export type ActivityKind =
  | "Listed"
  | "ListingUpdated"
  | "Delisted"
  | "OfferMade"
  | "OfferCancelled"
  | "Sold"
export interface ActivityView {
  id: string
  kind: ActivityKind
  serial: number | null
  /** The wallet's side of the event. */
  role: "buyer" | "seller"
  signature: string
  slot: number
  /** Set for sales. */
  price?: string
  time?: number
}

/** Open listings of the collection, cheapest first. Market derives each design's floor from it. */
export interface MarketOverview {
  cursor: number
  policy: MarketPolicy | null
  listings: ListingView[]
}
export interface CoinMarket {
  cursor: number
  policy: MarketPolicy | null
  /** The listing that escrows this coin, including one that is paused or expired and waits to be delisted. */
  listing: ListingView | null
  /** Open offers for this coin, highest first. */
  offers: OfferView[]
  /** Newest first. */
  sales: SaleView[]
  /** The value the gacha declared for this coin in SOL lamports, when its machine publishes one. */
  declared: string | null
}
export interface WalletMarket {
  cursor: number
  policy: MarketPolicy | null
  /** Every listing of this wallet that still escrows a coin: open, paused or expired. */
  listings: ListingView[]
  /** Every offer of this wallet that still escrows SOL: open, paused or expired. */
  made: OfferView[]
  /** Open offers on coins this wallet holds or has listed. */
  received: OfferView[]
  /** Newest first. */
  activity: ActivityView[]
}

/** One `update`, `rollback` or `reset` of the live feed (/api/live/stream), reduced to what a page reacts to. */
export interface LiveChange {
  cursor: number | null
  action: "update" | "rollback" | "reset"
  /** Entity kinds that changed. Empty on rollback and reset: refetch everything shown. */
  kinds: string[]
}
