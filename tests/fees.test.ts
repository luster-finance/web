import { describe, expect, test } from "bun:test"

import { MAX_U64, bps, parseSol, sol, solCompact, solShort, split } from "../src/market/fees.ts"

describe("marketplace settlement arithmetic", () => {
  // luster-finance/contracts docs/MARKETPLACE.md and tests/marketplace.ts: the amounts the program moved.
  test("matches the program's documented example", () => {
    const s = split(100_003n, 250, {
      basisPoints: 500,
      creators: [
        { address: "first", percentage: 33 },
        { address: "last", percentage: 67 },
      ],
    })
    expect(s.fee).toBe(2_500n)
    expect(s.royalty).toBe(5_000n)
    expect(s.creators).toEqual([
      { address: "first", amount: 1_650n },
      { address: "last", amount: 3_350n },
    ])
    expect(s.proceeds).toBe(92_503n)
  })

  test("an asset override with one creator takes the whole royalty", () => {
    const s = split(100_003n, 250, {
      basisPoints: 1000,
      creators: [{ address: "last", percentage: 100 }],
    })
    expect(s.creators).toEqual([{ address: "last", amount: 10_000n }])
    expect(s.proceeds).toBe(100_003n - 2_500n - 10_000n)
  })

  test("fee and royalty floor separately, and the last creator takes the remainder", () => {
    // 9,999 × 2.5% = 249.975 and 9,999 × 5% = 499.95: both round down, in the seller's favour.
    const s = split(9_999n, 250, {
      basisPoints: 500,
      creators: [
        { address: "a", percentage: 33 },
        { address: "b", percentage: 33 },
        { address: "c", percentage: 34 },
      ],
    })
    expect([s.fee, s.royalty]).toEqual([249n, 499n])
    // floor(499 × 33 / 100) = 164 twice; the last creator receives 499 − 328 = 171, not floor(499 × 34%) = 169.
    expect(s.creators.map((c) => c.amount)).toEqual([164n, 164n, 171n])
    expect(s.proceeds).toBe(9_999n - 249n - 499n)
  })

  test("a zero share keeps its place in the payout order", () => {
    const s = split(1_000_000n, 0, {
      basisPoints: 100,
      creators: [
        { address: "silent", percentage: 0 },
        { address: "paid", percentage: 100 },
      ],
    })
    expect(s.creators).toEqual([
      { address: "silent", amount: 0n },
      { address: "paid", amount: 10_000n },
    ])
  })

  test("no royalties plugin, or one without creators, pays no royalty", () => {
    expect(split(500_000_000n, 250, null)).toMatchObject({
      fee: 12_500_000n,
      royalty: 0n,
      proceeds: 487_500_000n,
      creators: [],
    })
    expect(split(500_000_000n, 250, { basisPoints: 0, creators: [] }).royalty).toBe(0n)
  })

  test("the parts always add up to the price, across the u64 range", () => {
    let seed = 0x9e3779b9n
    const next = () => (seed = (seed * 6364136223846793005n + 1442695040888963407n) & MAX_U64)
    for (let i = 0; i < 2000; i++) {
      const price = i === 0 ? MAX_U64 : next() >> BigInt(i % 60)
      const feeBps = Number(next() % 1001n)
      const basisPoints = Number(next() % 9000n)
      const first = Number(next() % 101n)
      const s = split(price, feeBps, {
        basisPoints,
        creators: [
          { address: "a", percentage: first },
          { address: "b", percentage: 100 - first },
        ],
      })
      expect(s.fee).toBe((price * BigInt(feeBps)) / 10_000n)
      expect(s.royalty).toBe((price * BigInt(basisPoints)) / 10_000n)
      expect(s.creators[0].amount).toBe((s.royalty * BigInt(first)) / 100n)
      expect(s.creators[0].amount + s.creators[1].amount).toBe(s.royalty)
      expect(s.fee + s.royalty + s.proceeds).toBe(price)
    }
  })

  test("refuses what the program refuses", () => {
    expect(() => split(-1n, 0, null)).toThrow(RangeError)
    expect(() => split(MAX_U64 + 1n, 0, null)).toThrow(RangeError)
    expect(() => split(1n, 10_001, null)).toThrow(RangeError)
    expect(() =>
      split(100n, 6000, { basisPoints: 5000, creators: [{ address: "a", percentage: 100 }] }),
    ).toThrow("exceed")
  })
})

describe("SOL amounts", () => {
  test("typed prices parse to exact lamports or not at all", () => {
    expect(parseSol("0.5")).toBe(500_000_000n)
    expect(parseSol(" 12 ")).toBe(12_000_000_000n)
    expect(parseSol(".000000001")).toBe(1n)
    expect(parseSol("1.")).toBe(1_000_000_000n)
    for (const bad of ["", ".", "0", "0.0", "-1", "1e3", "1,5", "0.0000000001", "abc", "1.2.3"])
      expect(parseSol(bad)).toBeNull()
    // More than u64 lamports cannot be an order.
    expect(parseSol("18446744074")).toBeNull()
    expect(parseSol("18446744073.709551615")).toBe(MAX_U64)
    expect(parseSol("00000000001")).toBe(1_000_000_000n)
  })

  test("lamports print exactly, and headlines round down", () => {
    expect(sol(487_500_000n)).toBe("0.4875")
    expect(sol("1000000000")).toBe("1")
    expect(sol(1_234_000_000_001n)).toBe("1,234.000000001")
    expect(sol(0n)).toBe("0")
    expect(solShort(487_599_999n)).toBe("0.4875")
    expect(solShort(99_999n)).toBe("<0.0001")
    expect(solShort(0n)).toBe("0")
    // The chip on a card: short at any size, rounded down.
    expect(
      ["99999", "250000000", "999999999", "12345678901", "123999999999", "12345678901234"].map(
        solCompact,
      ),
    ).toEqual(["<0.0001", "0.25", "0.9999", "12.34", "123", "12.3K"])
    expect(solCompact(999_999n * 1_000_000_000n)).toBe("999K")
    expect(solCompact(4_560_000n * 1_000_000_000n)).toBe("4.5M")
    expect(bps(250)).toBe("2.5%")
    expect(bps(1000)).toBe("10%")
    expect(bps(25)).toBe("0.25%")
  })
})
