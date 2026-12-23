import type { metadata } from "../inventory/v3"
export type Metadata = ReturnType<typeof metadata>
export interface Asset {
  serial: number
  id: string
  indexed?: boolean
  minted: boolean
  metadata?: Metadata | null
  metadataError?: string | null
  name?: string | null
  uri?: string | null
  owner?: string | null
  inEscrow?: boolean
  collection?: string | null
  updatedSlot?: number | null
}
export interface IndexStatus {
  indexedSlot: number | null
  indexedAt: number | null
  ageMs: number | null
  backlog: number
  scanning: boolean
  historyError: string | null
  lastError: string | null
  lastErrorAt: number | null
  running: boolean
  refreshing?: boolean
  /** `seeded` counts the coins registered so far. The pool opens once all of them are. */
  pool: { seeded: number; pending: number; availableSerials: number[] } | null
}
export interface Counts {
  size: number
  indexed: number
  minted: number
  inEscrow: number
  claimed: number
}
interface Page<T> {
  pool: string
  index: IndexStatus
  page: number
  pages: number
  total: number
  items: T[]
}
export interface Inventory extends Page<Asset> {
  counts: Counts
}
export interface Transfer {
  signature: string
  kind: string
  slot: number
  blockTime: number | null
  from: string | null
  to: string | null
}
export interface Detail {
  pool: string
  index: IndexStatus
  asset: Asset
  history: Transfer[]
}
export type Events = Page<{
  signature: string
  kind: string
  ok: boolean
  slot: number
  blockTime: number | null
  serials: number[]
}>
