import { describe, expect, test } from "bun:test"

import { demoPrizes, percent, poolOdds, prizeOf, tiers, yen } from "../src/gacha/prizes.ts"
import { designs } from "../src/inventory/v3.ts"

const all = Array.from({ length: 100 }, (_, i) => i + 1)

describe("demo prize table", () => {
  test("covers every design exactly once and uses known tiers", () => {
    expect(Object.keys(demoPrizes).sort()).toEqual(designs.map((d) => d.id).sort())
    const known = new Set(tiers.map((t) => t.id))
    for (const prize of Object.values(demoPrizes)) expect(known.has(prize.tier)).toBe(true)
  })
  test("maps a serial to its design, tier and demo value", () => {
    expect(prizeOf(10)).toMatchObject({ tier: "scarce", valueJpy: 300, tierName: "Scarce" })
    expect(prizeOf(51).design.id).toBe("nymph")
    expect(prizeOf(100).design.id).toBe("lion")
    expect(() => prizeOf(0)).toThrow(RangeError)
    expect(() => prizeOf(101)).toThrow(RangeError)
  })
})

describe("poolOdds", () => {
  test("full pool: tier shares 10/20/30/40 and expected value ¥520", () => {
    const odds = poolOdds(all)
    expect(odds.left).toBe(100)
    expect(odds.tiers.map((t) => [t.id, t.left, t.rate])).toEqual([
      ["grail", 10, 0.1],
      ["rare", 20, 0.2],
      ["scarce", 30, 0.3],
      ["common", 40, 0.4],
    ])
    expect(odds.expectedJpy).toBe(520)
    expect(odds.tiers[1]).toMatchObject({ minJpy: 650, maxJpy: 800 })
  })
  test("rates follow the coins left, and always sum to one", () => {
    // The live pool after the first three Devnet draws: serials 10, 15 and 62 are gone.
    const odds = poolOdds(all.filter((s) => ![10, 15, 62].includes(s)))
    expect(odds.left).toBe(97)
    const owl = odds.tiers.flatMap((t) => t.designs).find((d) => d.id === "owl")!
    expect(owl.left).toHaveLength(9)
    expect(owl.rate).toBeCloseTo(9 / 97, 12)
    expect(odds.tiers.reduce((sum, t) => sum + t.rate, 0)).toBeCloseTo(1, 12)
    expect(odds.expectedJpy).toBeCloseTo((52000 - 300 - 800 - 360) / 97, 9)
  })
  test("an exhausted tier has rate zero and the rest absorb it", () => {
    const odds = poolOdds(all.filter((s) => s <= 50 || s > 60))
    expect(odds.tiers[0]).toMatchObject({ id: "grail", left: 0, rate: 0 })
    expect(odds.tiers[3].rate).toBeCloseTo(40 / 90, 12)
  })
  test("empty pool: no expected value, all rates zero", () => {
    const odds = poolOdds([])
    expect(odds.expectedJpy).toBeNull()
    expect(odds.tiers.every((t) => t.rate === 0)).toBe(true)
  })
  test("ignores duplicates and rejects serials outside the edition", () => {
    expect(poolOdds([1, 1, 2]).left).toBe(2)
    expect(() => poolOdds([0])).toThrow(RangeError)
  })
})

test("formats yen and percentages", () => {
  expect(yen(519.6)).toBe("¥520")
  expect(yen(2000)).toBe("¥2,000")
  expect(percent(0.1)).toBe("10%")
  expect(percent(9 / 97)).toBe("9.3%")
  expect(percent(1 / 97)).toBe("1%")
  expect(percent(0)).toBe("0%")
  expect(percent(1)).toBe("100%")
  expect(percent(0.0004)).toBe("<0.1%")
})
