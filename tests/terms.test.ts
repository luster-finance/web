import { describe, expect, test } from "bun:test"

import { split } from "../src/market/fees.ts"
import { TermsChanged, TradeError, agreedProceeds } from "../src/market/terms.ts"

const SOL = 1_000_000_000n
const royalties = { basisPoints: 500, creators: [{ address: "creator", percentage: 100 }] }

describe("the seller's minimum proceeds", () => {
  // The three seller actions (list, edit price, accept offer) all pass through this check before signing.
  test("the amount shown goes on chain unchanged while the terms hold", () => {
    const shown = split(SOL, 250, null).proceeds
    expect(shown).toBe(975_000_000n)
    expect(agreedProceeds(SOL, shown, { feeBps: 250, royalties: null })).toBe(975_000_000n)
  })

  test("a fee raised after the dialog opened stops the trade instead of lowering the minimum", () => {
    // 1 SOL without royalties: shown 0.975 SOL at 2.5%. At 5% the seller would net 0.950 SOL.
    const shown = split(SOL, 250, null).proceeds
    const attempt = () => agreedProceeds(SOL, shown, { feeBps: 500, royalties: null })
    expect(attempt).toThrow(TermsChanged)
    expect(attempt).toThrow(TradeError)
    expect(attempt).toThrow("confirm again")
  })

  test("a royalty that appears or changes stops it too, and so does a fee that fell", () => {
    const shown = split(SOL, 250, null).proceeds
    expect(() => agreedProceeds(SOL, shown, { feeBps: 250, royalties })).toThrow(TermsChanged)
    const withRoyalty = split(SOL, 250, royalties).proceeds
    expect(() =>
      agreedProceeds(SOL, withRoyalty, {
        feeBps: 250,
        royalties: { ...royalties, basisPoints: 600 },
      }),
    ).toThrow(TermsChanged)
    // Better terms are still different terms: the seller sees the new figure before signing.
    expect(() => agreedProceeds(SOL, shown, { feeBps: 100, royalties: null })).toThrow(TermsChanged)
  })

  test("the seller confirms the new breakdown and the new amount is then the minimum", () => {
    const reshown = split(SOL, 500, null).proceeds
    expect(agreedProceeds(SOL, reshown, { feeBps: 500, royalties: null })).toBe(950_000_000n)
  })
})
