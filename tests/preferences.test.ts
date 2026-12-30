import { describe, expect, test } from "bun:test"

import { message } from "../src/i18n/messages"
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

for (const [locale, week, month, all] of [
  ["en", "in 7D", "in 30D", "all time"],
  ["ja", "7日間", "30日間", "全期間"],
  ["zh-CN", "7天内", "30天内", "全部时间"],
  ["ko", "7일간", "30일간", "전체 기간"],
] as const) {
  test(`chart periods stay localized without translating unrelated sentences (${locale})`, () => {
    expect(message("in 7D", locale)).toBe(week)
    expect(message("in 30D", locale)).toBe(month)
    expect(message("all time", locale)).toBe(all)
    for (const text of ["The index could not answer. Try again in a moment.", "in a moment"])
      expect(message(text, locale)).toBe(text)
  })
}
