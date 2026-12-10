// Price history of one coin, as the coin detail charts it.
//
// CONTRACT. `priceHistory` is the only thing the UI calls. Today it returns DEMO DATA generated below: the coins
// are fictional and nothing has been listed or sold. When the index serves marketplace sales (LUS-47), replace
// the body of `priceHistory` with that request and return `source: "index"`; the chart needs no other change.
import { prizeOf } from "../gacha/prizes.ts"

export interface PricePoint {
  /** Unix seconds. */
  time: number
  priceJpy: number
}
export interface PriceHistory {
  serial: number
  currency: "JPY"
  /** "demo" is the generated series below. The chart labels it as demo data whenever this is not "index". */
  source: "demo" | "index"
  /** The value the gacha declares for this coin. Drawn as the reference line. */
  declaredJpy: number
  /** Oldest first. A price holds until the next point. */
  points: PricePoint[]
}

export const RANGES = [
  { id: "7d", label: "7D", days: 7 },
  { id: "30d", label: "30D", days: 30 },
  { id: "all", label: "All", days: null },
] as const
export type RangeId = (typeof RANGES)[number]["id"]

const DAY = 86_400
const DEMO_DAYS = 120

// Small deterministic generator, so a coin shows the same demo series on every device and in every test.
function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** DEMO DATA: a price that moves on about one day in three and drifts back towards the declared value. */
export function demoPriceHistory(serial: number, now = Date.now()): PriceHistory {
  const declaredJpy = prizeOf(serial).valueJpy
  const random = mulberry32(serial * 7919)
  const today = Math.floor(now / 1000 / DAY) * DAY
  let price = declaredJpy * (0.9 + random() * 0.25)
  const points: PricePoint[] = []
  for (let day = DEMO_DAYS; day >= 0; day--) {
    const moved = random() < 0.34
    const step = (random() - 0.5) * 0.12 + ((declaredJpy - price) / declaredJpy) * 0.08
    if (moved || day === DEMO_DAYS) {
      if (day !== DEMO_DAYS) price = Math.max(declaredJpy * 0.6, price * (1 + step))
      points.push({ time: today - day * DAY, priceJpy: Math.round(price) })
    }
  }
  return { serial, currency: "JPY", source: "demo", declaredJpy, points }
}

/** The one call the coin detail makes. Asynchronous because the real source is a request. */
export async function priceHistory(serial: number, now = Date.now()): Promise<PriceHistory> {
  return demoPriceHistory(serial, now)
}

/** The point in force at `time`: the latest one at or before it, or the first point. */
export function pointAt(points: PricePoint[], time: number) {
  let found = points[0]
  for (const point of points) if (point.time <= time) found = point
  return found
}

/**
 * The points to draw for a range: the price in force when the range starts, then every change inside it, then
 * the latest price carried to `now`, so the line always spans the whole range.
 */
export function pointsInRange(history: PriceHistory, range: RangeId, now = Date.now()) {
  const end = Math.floor(now / 1000)
  const days = RANGES.find((r) => r.id === range)?.days
  const first = history.points[0]
  if (!first) return []
  const start = days == null ? first.time : Math.max(first.time, end - days * DAY)
  const before = pointAt(history.points, start)
  const inside = history.points.filter((p) => p.time > start && p.time <= end)
  const last = inside.at(-1) ?? before
  return [
    { time: start, priceJpy: before.priceJpy },
    ...inside,
    { time: end, priceJpy: last.priceJpy },
  ]
}

export function summarize(points: PricePoint[]) {
  if (!points.length) return null
  const prices = points.map((p) => p.priceJpy)
  const first = prices[0],
    last = prices.at(-1)!
  return {
    first,
    last,
    low: Math.min(...prices),
    high: Math.max(...prices),
    /** Change over the range as a fraction: 0.05 is +5%. */
    change: first ? (last - first) / first : 0,
  }
}

/** Marketplace actions (buy, offer, list) are wired in LUS-49. Until then the detail shows them disabled. */
export const MARKETPLACE_ENABLED = false
