import { describe, expect, test } from "bun:test"

import { prizeOf } from "../src/gacha/prizes.ts"
import {
  demoPriceHistory,
  pointAt,
  pointsInRange,
  priceHistory,
  summarize,
  RANGES,
} from "../src/market/prices.ts"

const NOW = Date.UTC(2026, 11, 10, 12)
const DAY = 86_400

describe("price history", () => {
  test("the demo series is labelled, deterministic, ordered and anchored to the declared value", async () => {
    for (const serial of [1, 37, 51, 100]) {
      const history = await priceHistory(serial, NOW)
      expect(history).toEqual(demoPriceHistory(serial, NOW))
      expect(history.source).toBe("demo")
      expect(history.currency).toBe("JPY")
      expect(history.declaredJpy).toBe(prizeOf(serial).valueJpy)
      expect(history.points.length).toBeGreaterThan(10)
      const times = history.points.map((p) => p.time)
      expect(times).toEqual([...times].sort((a, b) => a - b))
      expect(times.at(-1)!).toBeLessThanOrEqual(NOW / 1000)
      for (const point of history.points) {
        expect(point.priceJpy).toBeGreaterThanOrEqual(history.declaredJpy * 0.6)
        expect(point.priceJpy).toBeLessThanOrEqual(history.declaredJpy * 1.6)
      }
    }
    expect(demoPriceHistory(1, NOW).points).not.toEqual(demoPriceHistory(2, NOW).points)
  })

  test("a range starts at the price in force and ends now", () => {
    const history = demoPriceHistory(12, NOW)
    const end = Math.floor(NOW / 1000)
    for (const { id, days } of RANGES) {
      const points = pointsInRange(history, id, NOW)
      expect(points.at(-1)!.time).toBe(end)
      expect(points.at(-1)!.priceJpy).toBe(history.points.at(-1)!.priceJpy)
      expect(points[0].time).toBe(days == null ? history.points[0].time : end - days * DAY)
      const inForce = pointAt(history.points, points[0].time)
      expect(points[0].priceJpy).toBe(inForce.priceJpy)
    }
    expect(pointsInRange(history, "7d", NOW).length).toBeLessThan(
      pointsInRange(history, "all", NOW).length,
    )
    expect(pointsInRange({ ...history, points: [] }, "all", NOW)).toEqual([])
  })

  test("summary gives low, high, latest and the change over the range", () => {
    expect(
      summarize([
        { time: 1, priceJpy: 200 },
        { time: 2, priceJpy: 260 },
        { time: 3, priceJpy: 180 },
        { time: 4, priceJpy: 220 },
      ]),
    ).toEqual({ first: 200, last: 220, low: 180, high: 260, change: 0.1 })
    expect(summarize([])).toBeNull()
  })
})
