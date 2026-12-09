// DEMO DATA. The Edition V3 program has no tiers and no prices: it picks one coin uniformly from the coins still
// in escrow. The tier of each design and its reference value below exist only in this file, for the demo. The
// coins are fictional and have no market price. Drop rates are not demo data: they follow from the on-chain
// availability bitmap (see `poolOdds`). docs/specs/gacha-redesign.md lists the contract changes that would move
// tiers and values on chain.
import { SIZE, designs } from "../inventory/v3.ts"

export type TierId = "grail" | "rare" | "scarce" | "common"
export interface Tier {
  id: TierId
  name: string
}
export const tiers: readonly Tier[] = [
  { id: "grail", name: "Grail" },
  { id: "rare", name: "Rare" },
  { id: "scarce", name: "Scarce" },
  { id: "common", name: "Common" },
]
export type DesignId = (typeof designs)[number]["id"]

/** Demo tier and demo reference value in yen for one coin of each design. */
export const demoPrizes: Readonly<Record<DesignId, { tier: TierId; valueJpy: number }>> = {
  nymph: { tier: "grail", valueJpy: 2000 },
  laureate: { tier: "rare", valueJpy: 800 },
  solidus: { tier: "rare", valueJpy: 650 },
  ducat: { tier: "scarce", valueJpy: 420 },
  rider: { tier: "scarce", valueJpy: 360 },
  owl: { tier: "scarce", valueJpy: 300 },
  lion: { tier: "common", valueJpy: 220 },
  pillars: { tier: "common", valueJpy: 180 },
  kaiyuan: { tier: "common", valueJpy: 150 },
  square: { tier: "common", valueJpy: 120 },
}
export const TICKET_JPY = 500
const PER_DESIGN = SIZE / designs.length

export interface DesignOdds {
  id: DesignId
  name: string
  image: string
  metal: string
  denomination: string
  culture: string
  tier: TierId
  valueJpy: number
  /** Serials of this design, in order. */
  serials: number[]
  /** Serials still in the pool. */
  left: number[]
  /** Chance that the next settled draw is a coin of this design. */
  rate: number
}
export interface TierOdds extends Tier {
  left: number
  size: number
  rate: number
  minJpy: number
  maxJpy: number
  designs: DesignOdds[]
}
export interface PoolOdds {
  /** Coins in the pool. Every one of them is equally likely. */
  left: number
  size: number
  /** Mean demo value of a coin in the pool, in yen. Null when the pool is empty. */
  expectedJpy: number | null
  tiers: TierOdds[]
}

export const designOf = (serial: number) => {
  const design = designs[Math.floor((serial - 1) / PER_DESIGN)]
  if (!Number.isInteger(serial) || !design) throw new RangeError(`Serial must be 1..${SIZE}`)
  return design
}
export const prizeOf = (serial: number) => {
  const design = designOf(serial)
  const prize = demoPrizes[design.id]
  return { ...prize, design, tierName: tiers.find((t) => t.id === prize.tier)!.name }
}

/** Drop rates and expected value for a pool that holds exactly `available` (serials still in escrow). */
export function poolOdds(available: Iterable<number>): PoolOdds {
  const live = new Set<number>()
  for (const serial of available) {
    designOf(serial)
    live.add(serial)
  }
  const left = live.size
  const share = (n: number) => (left ? n / left : 0)
  const rows: DesignOdds[] = designs.map((design, index) => {
    const serials = Array.from({ length: PER_DESIGN }, (_, i) => index * PER_DESIGN + i + 1)
    const remaining = serials.filter((serial) => live.has(serial))
    return {
      id: design.id,
      name: design.name,
      image: design.image,
      metal: design.metal,
      denomination: design.denomination,
      culture: design.culture,
      ...demoPrizes[design.id],
      serials,
      left: remaining,
      rate: share(remaining.length),
    }
  })
  let total = 0
  for (const row of rows) total += row.valueJpy * row.left.length
  return {
    left,
    size: SIZE,
    expectedJpy: left ? total / left : null,
    tiers: tiers.map((tier) => {
      const inTier = rows
        .filter((row) => row.tier === tier.id)
        .sort((a, b) => b.valueJpy - a.valueJpy)
      const count = inTier.reduce((n, row) => n + row.left.length, 0)
      return {
        ...tier,
        left: count,
        size: inTier.length * PER_DESIGN,
        rate: share(count),
        minJpy: Math.min(...inTier.map((row) => row.valueJpy)),
        maxJpy: Math.max(...inTier.map((row) => row.valueJpy)),
        designs: inTier,
      }
    }),
  }
}

export const yen = (value: number) => "¥" + Math.round(value).toLocaleString("en-US")
/** 0.1031 → "10.3%". Rates below 0.1% that are not zero show as "<0.1%". */
export function percent(rate: number) {
  if (rate <= 0) return "0%"
  if (rate < 0.001) return "<0.1%"
  const value = rate * 100
  return (
    (value >= 99.95 || Number.isInteger(+value.toFixed(1)) ? value.toFixed(0) : value.toFixed(1)) +
    "%"
  )
}
