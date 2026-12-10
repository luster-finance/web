// Price history of one coin, as the coin detail charts it.
//
// Two sources. With the indexer configured, `salesHistory` turns the coin's settled marketplace sales (SOL) into
// the series, with the value its gacha machine declared as the reference line when the machine publishes one.
// Without it, `demoPriceHistory` returns DEMO DATA in yen: the coins are fictional and nothing has been sold.
// The chart labels the demo series as such.
import { prizeOf } from "../gacha/prizes.ts"
import type { CoinMarket } from "./types"

export interface PricePoint {
  /** Unix seconds. */
  time: number
  price: number
}
export interface PriceHistory {
  serial: number
  currency: "JPY" | "SOL"
  /** "demo" is the generated series below. The chart labels it as demo data whenever this is not "index". */
  source: "demo" | "index"
  /** The value the gacha declares for this coin, drawn as the reference line. Null when it declares none. */
  declared: number | null
  /** Oldest first. A price holds until the next point. */
  points: PricePoint[]
}

const LAMPORTS = 1e9
/** The coin's settled sales from the indexer (newest first in `market.sales`) as a chart series in SOL. */
export function salesHistory(
  serial: number,
  market: Pick<CoinMarket, "sales" | "declared">,
): PriceHistory {
  return {
    serial,
    currency: "SOL",
    source: "index",
    declared: market.declared == null ? null : Number(market.declared) / LAMPORTS,
    points: market.sales
      .map((sale) => ({ time: sale.time, price: Number(sale.price) / LAMPORTS }))
      .sort((a, b) => a.time - b.time),
  }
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
  const declared = prizeOf(serial).valueJpy
  const random = mulberry32(serial * 7919)
  const today = Math.floor(now / 1000 / DAY) * DAY
  let price = declared * (0.9 + random() * 0.25)
  const points: PricePoint[] = []
  for (let day = DEMO_DAYS; day >= 0; day--) {
    const moved = random() < 0.34
    const step = (random() - 0.5) * 0.12 + ((declared - price) / declared) * 0.08
    if (moved || day === DEMO_DAYS) {
      if (day !== DEMO_DAYS) price = Math.max(declared * 0.6, price * (1 + step))
      points.push({ time: today - day * DAY, price: Math.round(price) })
    }
  }
  return { serial, currency: "JPY", source: "demo", declared, points }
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
  return [{ time: start, price: before.price }, ...inside, { time: end, price: last.price }]
}

export function summarize(points: PricePoint[]) {
  if (!points.length) return null
  const prices = points.map((p) => p.price)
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

/** "¥1,200" or "0.25 SOL": a chart value in its series' currency. SOL shows at most four decimals. */
export const money = (value: number, currency: PriceHistory["currency"]) =>
  currency === "JPY"
    ? "¥" + Math.round(value).toLocaleString("en-US")
    : value > 0 && value < 0.0001
      ? "<0.0001 SOL"
      : `${+value.toFixed(value < 1 ? 4 : 2)} SOL`
