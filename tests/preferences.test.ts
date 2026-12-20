import { describe, expect, test } from "bun:test"

import { message, receiptAmount } from "../src/i18n/messages"
import { preferences, fiat, locales } from "../src/i18n/preferences"

describe("display preferences", () => {
  test("the language decides the currency, and a saved currency no longer overrides it", () => {
    expect(preferences("de;q=1,ja-US;q=0.9,ko;q=0.2", null, "")).toEqual({
      locale: "ja",
      currency: "JPY",
    })
    expect(preferences("en-JP", null, "")).toEqual({ locale: "en", currency: "USD" })
    expect(preferences("ko-KR", null, "luster_currency=CNY")).toEqual({
      locale: "ko",
      currency: "KRW",
    })
    expect(preferences("zh-CN", null, "luster_currency=USD")).toEqual({
      locale: "zh-CN",
      currency: "CNY",
    })
    expect(preferences("zh-CN", null, "luster_locale=ja;luster_currency=invalid")).toEqual({
      locale: "ja",
      currency: "JPY",
    })
    expect(preferences("ja-JP", "en", "luster_currency=JPY")).toEqual({
      locale: "en",
      currency: "USD",
    })
    expect(preferences("de;q=0,fr", null, "luster_locale=bad")).toEqual({
      locale: "en",
      currency: "USD",
    })
  })
  test("a missing rate never relabels the original amount", () => {
    expect(fiat(500, "JPY", { locale: "en", currency: "USD" }, null)).toBe("¥500")
    expect(fiat(500, "JPY", { locale: "en", currency: "USD" }, { USD: 1, JPY: 150 })).toBe("$3.33")
  })
})

test("CNY and JPY stay distinct across all picker languages and compact card prices", () => {
  for (const locale of locales)
    for (const compact of [true, false]) {
      expect(
        fiat(12345678, "JPY", { locale, currency: "CNY" }, { JPY: 10, CNY: 1 }, compact),
      ).toContain("CN¥")
      expect(fiat(12345678, "JPY", { locale, currency: "JPY" }, null, compact)).not.toContain("CN¥")
    }
})

test("a paid receipt keeps the settled USDC units when displaying a Japanese euro ticket", () => {
  const pref = { locale: "ja", currency: "EUR", rates: { JPY: 200, EUR: 1 } } as const
  expect(receiptAmount("3.333334 USDC", 500, pref)).toBe("3.333334 USDC（チケット €2.50）")
  expect(receiptAmount("3.333334 USDC", undefined, pref)).toBe("3.333334 USDC")
})

test("the liquidity verdict and chart change use their own translations", () => {
  const verdict =
    "Solana pools hold about $10M and traded about $3M in 24h. A payment this size barely moves the price."
  expect(message(verdict, "ja")).toBe(
    "Solanaで交換に使える資金は約$10M、過去24時間の取引額は約$3Mです。この支払額が価格に与える影響は小さいと見込まれます。",
  )
  expect(message("+5% in 30d", "ja")).toBe(message("30d", "ja") + "間で +5%")
})

test("the payment sheet translates the complete wallet hint in Japanese", () => {
  const hint =
    "To pay, open a wallet that supports Solana Devnet (Phantom, Solflare, Backpack…) in this browser."
  expect(message(hint, "ja")).toBe(
    "支払うには、このブラウザでSolana Devnet対応のウォレット（Phantom、Solflare、Backpackなど）を開いてください。",
  )
})

test("the normal build preserves existing draw labels without review copy", () => {
  for (const locale of ["ja", "zh-CN", "ko"] as const) {
    expect(message("Request ", locale)).toBe("Request ")
    expect(message("Transfer", locale)).toBe("Transfer")
    expect(message("Draw review · Sample data", locale)).toBe("Draw review · Sample data")
  }
})
