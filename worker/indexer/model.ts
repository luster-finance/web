// The indexer's Web contract, copied from luster-finance/contracts `indexer/model.ts` and
// `indexer/market-events.ts` (types only). Token amounts, chain u64 values and Unix timestamps are decimal
// strings in the mint's smallest unit; SOL is the all-ones System Program address.
export type Payment = { mint: string; amount: string }
export type MachineConfig = {
  number: string
  admin: string
  quoteSigner: string
  treasury: string
  decimals: number
  oddsVersion: string
  paused: boolean
  timeoutSlots: string
  buybackBps: number
  withdrawn: string
}
export type Pool = {
  config?: MachineConfig
  refunded?: number
  issuedMask?: number
  paidConfig?: { quoteSigner: string; treasury: string }
  id: string
  version: "v2" | "v3" | "weighted"
  capacity: number
  seeded: number
  requested: number
  settled: number
  remaining: number
  open: boolean
  ticket: Payment | null
}
export type Tier = { id: string; pool: string; weight: number; remaining: number }
export type TierOdds = Tier & { numerator: number; denominator: number }
export type Prize = {
  id: string
  pool: string
  tier: string
  serial: number
  name: string | null
  owner: string | null
  available: boolean
  registry?: string
  declaredValue?: string
}
export type Draw = {
  id: string
  pool: string
  buyer: string
  sequence: number
  requestId: string
  randomness: string | null
  status: "pending" | "fulfilled" | "settled" | "refunded" | "boughtBack"
  output: string | null
  asset: string | null
  oddsVersion?: string
  deadlineSlot?: string
  buybackAmount?: string
  claim?: { recipient: string; payment: Payment; refunded: boolean }
  payment: Payment
  requestSlot: number
  updatedSlot: number
  signature: string
}

export type MarketConfig = {
  id: string
  kind: "ConfigUpdated"
  admin: string
  treasury: string
  feeBps: number
  paused: boolean
  paymentMints: string[]
}
export type OrderStatus = "open" | "expired" | "cancelled" | "filled"
export type Listing = {
  id: string
  kind: "Listed" | "ListingUpdated"
  order: string
  seller: string
  asset: string
  collection: string
  design: string
  mint: string
  price: string
  minProceeds: string
  expiry: string
  tier: string | null
  status: OrderStatus
}
export type Offer = {
  id: string
  kind: "OfferMade"
  order: string
  buyer: string
  target: string
  collectionBid: boolean
  mint: string
  price: string
  expiry: string
  nonce: string
  asset: string | null
  collection: string | null
  status: OrderStatus
}
export type Sale = {
  id: string
  kind: "Sold"
  order: string
  asset: string
  collection: string
  design: string
  seller: string
  buyer: string
  mint: string
  price: string
  fee: string
  royalty: string
  timestamp: string
  slot: number
  signature: string
  tier: string | null
}
export type MarketEventKind =
  | "ConfigUpdated"
  | "Listed"
  | "ListingUpdated"
  | "Delisted"
  | "OfferMade"
  | "OfferCancelled"
  | "OfferAccepted"
  | "Sold"
export type WalletActivity = {
  id: string
  slot: number
  signature: string
  kind: MarketEventKind
  order: string
  buyer: string | null
  seller: string | null
  asset: string | null
}
export type PriceHistory = {
  sales: Page<Sale>
  references: { kind: "declared-value"; asset: string; mint: string; amount: string }[]
  nextReference: string | null
}

export type Kind =
  | "market"
  | "identity"
  | "listing"
  | "offer"
  | "sale"
  | "activity"
  | "pool"
  | "tier"
  | "prize"
  | "draw"
  | "buyback"
  | "refund"
  | "user"
export type Head = { slot: number; hash: string }
export type StreamChange = {
  cursor: number
  slot: number
  action: "update" | "rollback"
  keys: Partial<Record<Kind, string[]>>
}
export type Snapshot<T> = { head: Head | null; finalized: Head | null; cursor: number; data: T }
export type Page<T> = { items: T[]; next: string | null }

export const NATIVE_MINT = "11111111111111111111111111111111"
