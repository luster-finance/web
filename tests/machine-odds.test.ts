import { describe, expect, test } from "bun:test"

import { formatRange, formatValue, machineOdds } from "../src/gacha/machine-odds.ts"
import { poolOdds } from "../src/gacha/prizes.ts"
import type { Machine } from "../src/inventory/types"

const SOL_MINT = "11111111111111111111111111111111"
const POOL = "pool"
const all = Array.from({ length: 100 }, (_, i) => i + 1)

/** The uniform inventory pool as the indexer publishes it: one tier, no ticket price, no declared values. */
function uniform(left = all): Machine {
  return {
    ticket: null,
    decimals: null,
    tiers: [
      {
        id: POOL + ":uniform",
        weight: 1,
        remaining: left.length,
        numerator: left.length ? 1 : 0,
        denominator: left.length ? 1 : 0,
      },
    ],
    prizes: all.map((serial) => ({ serial, tier: POOL + ":uniform", declared: null })),
  }
}
/**
 * A weighted machine over the same 100 coins. Tier index runs from common (0) to grail (3); serials 1-70 are
 * tier 0, 71-90 tier 1, 91-99 tier 2 and 100 tier 3. Declared values are lamports.
 */
function weighted(weights: number[], declared: (serial: number) => string | null): Machine {
  const tier = (serial: number) => (serial <= 70 ? 0 : serial <= 90 ? 1 : serial <= 99 ? 2 : 3)
  const remaining = [70, 20, 9, 1]
  const total = weights.reduce((n, w) => n + w, 0)
  return {
    ticket: { mint: SOL_MINT, amount: "100000000" },
    decimals: 9,
    tiers: weights.map((weight, i) => ({
      id: `${POOL}:${i}`,
      weight,
      remaining: remaining[i],
      numerator: weight,
      denominator: total,
    })),
    prizes: all.map((serial) => ({
      serial,
      tier: `${POOL}:${tier(serial)}`,
      declared: declared(serial),
    })),
  }
}
const value = (serial: number) =>
  String(serial <= 70 ? 50_000_000 : serial <= 90 ? 200_000_000 : serial <= 99 ? 1e9 : 10e9)
const rates = (m: ReturnType<typeof machineOdds>) =>
  Object.fromEntries(m.tiers.map((t) => [t.id, +t.rate.toFixed(6)]))

describe("odds and values from the machine", () => {
  test("the uniform pool keeps its true rates and shows no value: nothing comes from the demo table", () => {
    const m = machineOdds(uniform(), all)
    // The same probabilities the page derived from the bitmap, since every coin is equally likely.
    const demo = poolOdds(all)
    for (const tier of demo.tiers)
      expect(m.tiers.find((t) => t.id === tier.id)!.rate).toBeCloseTo(tier.rate, 12)
    expect(m.weighted).toBe(false)
    // A full pool showed ¥520 from demo values. The machine declares none, so there is no expected value.
    expect(demo.expectedJpy).toBe(520)
    expect(m.expected).toBeNull()
    expect(m.currency).toBeNull()
    expect(m.tiers.every((t) => t.declared === null)).toBe(true)
    expect([...m.designs.values()].every((d) => d.declared === null && d.left === 10)).toBe(true)
    expect(m.valueOf(1)).toBeNull()
    expect(formatRange(m.tiers[0].declared, m.currency)).toBeNull()
  })

  test("a weighted machine's rates follow its weights, not the number of coins", () => {
    const m = machineOdds(weighted([70, 20, 9, 1], value), all)
    expect(m.weighted).toBe(true)
    expect(rates(m)).toEqual({ grail: 0.01, rare: 0.09, scarce: 0.2, common: 0.7 })
    // Only the weights change: same coins, same values, different odds and a different expected value.
    const shifted = machineOdds(weighted([40, 30, 20, 10], value), all)
    expect(rates(shifted)).toEqual({ grail: 0.1, rare: 0.2, scarce: 0.3, common: 0.4 })
    expect(m.currency).toEqual({ mint: SOL_MINT, decimals: 9, symbol: "SOL" })
    // 0.7 × 0.05 + 0.2 × 0.2 + 0.09 × 1 + 0.01 × 10 = 0.265 SOL
    expect(m.expected).toBeCloseTo(265_000_000, 3)
    // 0.4 × 0.05 + 0.3 × 0.2 + 0.2 × 1 + 0.1 × 10 = 1.28 SOL
    expect(shifted.expected).toBeCloseTo(1_280_000_000, 3)
    expect(formatValue(m.expected!, m.currency!)).toBe("0.265 SOL")
    expect(formatValue(123_400_000, m.currency!)).toBe("0.1234 SOL")
    expect(formatValue(shifted.expected!, shifted.currency!)).toBe("1.28 SOL")
    expect(formatRange(m.tiers.find((t) => t.id === "grail")!.declared, m.currency)).toBe("10 SOL")
    expect(m.valueOf(100)).toBe(10e9)
  })

  test("an emptied tier gives its weight to the rest, and drawn coins have no chance", () => {
    const machine = weighted([70, 20, 9, 1], value)
    // The grail is gone: the indexer reports its tier with numerator 0 over the remaining 99.
    machine.tiers[3] = { ...machine.tiers[3], remaining: 0, numerator: 0 }
    for (const tier of machine.tiers) tier.denominator = 99
    const m = machineOdds(machine, all.slice(0, 99))
    expect(m.left).toBe(99)
    expect(rates(m)).toEqual({ grail: 0, rare: 0.090909, scarce: 0.20202, common: 0.707071 })
    expect(m.tiers.reduce((n, t) => n + t.rate, 0)).toBeCloseTo(1, 12)
  })

  test("one missing declared value leaves the expected value unset, not understated", () => {
    const m = machineOdds(
      weighted([70, 20, 9, 1], (serial) => (serial === 100 ? null : value(serial))),
      all,
    )
    expect(m.expected).toBeNull()
    expect(m.tiers.find((t) => t.id === "grail")!.declared).toBeNull()
    expect(m.tiers.find((t) => t.id === "common")!.declared).toEqual({
      min: 50_000_000,
      max: 50_000_000,
    })
    // Once that coin is drawn, every coin that can still be won has a value again.
    const machine = weighted([70, 20, 9, 1], (serial) => (serial === 100 ? null : value(serial)))
    machine.tiers[3] = { ...machine.tiers[3], remaining: 0, numerator: 0 }
    for (const tier of machine.tiers) tier.denominator = 99
    expect(machineOdds(machine, all.slice(0, 99)).expected).not.toBeNull()
  })

  test("values in a mint whose decimals are unknown are not shown as if they were SOL", () => {
    const machine = weighted([70, 20, 9, 1], value)
    machine.ticket = { mint: "UnknownMint1111111111111111111111111111111", amount: "1" }
    machine.decimals = null
    const m = machineOdds(machine, all)
    expect(m.currency).toBeNull()
    expect(m.expected).toBeNull()
    // The machine's own decimals settle it.
    machine.decimals = 6
    const known = machineOdds(machine, all)
    expect(known.currency).toMatchObject({ decimals: 6, symbol: "Unkn…" })
    expect(formatValue(10e9, known.currency!)).toBe("10,000 Unkn…")
  })
})
