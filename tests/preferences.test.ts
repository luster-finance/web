import { describe, expect, test } from "bun:test"

import { message } from "../src/i18n/messages"
import { preferences, fiat } from "../src/i18n/preferences"

describe("display preferences", () => {
  test("visitor country determines currency independently from browser language", () => {
    expect(preferences("de;q=1,ja;q=0.9,ko;q=0.2", "DE", "")).toEqual({
      locale: "ja",
      currency: "EUR",
    })
    expect(preferences("ko-KR", "US", "luster_currency=CNY")).toEqual({
      locale: "ko",
      currency: "CNY",
    })
    expect(preferences("zh-CN", "KR", "luster_locale=en")).toEqual({
      locale: "en",
      currency: "KRW",
    })
    expect(preferences("de;q=0,fr", null, "luster_locale=bad")).toEqual({
      locale: "en",
      currency: "USD",
    })
    expect(preferences("ja-JP", null, "")).toEqual({ locale: "ja", currency: "JPY" })
  })
  test("a missing rate never relabels the original amount", () => {
    expect(fiat(500, "JPY", { locale: "en", currency: "USD" }, null)).toBe("¥500")
    expect(fiat(500, "JPY", { locale: "en", currency: "USD" }, { USD: 1, JPY: 150 })).toBe("$3.33")
  })
})

test("trade confirmations report the completed action and refund in the selected language", () => {
  for (const [locale, offer, refund, listed] of [
    [
      "ja",
      "0.5 SOL でオファー",
      "オファーを取り消し、0.5 SOL を返金しました",
      "0.5 SOL で出品しました",
    ],
    ["zh-CN", "报价 0.5 SOL", "报价已撤销，已退还 0.5 SOL", "已按 0.5 SOL 挂单"],
    ["ko", "0.5 SOL 제안", "제안을 취소하고 0.5 SOL을 환불했습니다", "0.5 SOL에 판매 등록했습니다"],
  ] as const) {
    expect(message("Offer 0.5 SOL", locale)).toBe(offer)
    expect(message("Offer cancelled. 0.5 SOL refunded", locale)).toBe(refund)
    expect(message("Listed for 0.5 SOL", locale)).toBe(listed)
  }
})
