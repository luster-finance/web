import { describe, expect, test } from "bun:test"

import { nftLabel } from "../src/gacha/intent"
import { message, receiptAmount } from "../src/i18n/messages"
import { preferences, fiat, locales } from "../src/i18n/preferences"
import { freshness } from "../src/inventory/api"

describe("display preferences", () => {
  test("the resolved language determines the default, and an explicit currency wins", () => {
    expect(preferences("de;q=1,ja-US;q=0.9,ko;q=0.2", null, "")).toEqual({
      locale: "ja",
      currency: "JPY",
    })
    expect(preferences("en-JP", null, "")).toEqual({ locale: "en", currency: "USD" })
    expect(preferences("ko-KR", null, "luster_currency=CNY")).toEqual({
      locale: "ko",
      currency: "CNY",
    })
    expect(preferences("zh-CN", null, "luster_locale=ja;luster_currency=invalid")).toEqual({
      locale: "ja",
      currency: "JPY",
    })
    expect(preferences("ja-JP", "ko", "luster_locale=ja")).toEqual({
      locale: "ko",
      currency: "USD",
    })
    expect(preferences("ja-JP", "en", "luster_currency=JPY")).toEqual({
      locale: "en",
      currency: "JPY",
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

test("paid draw results and delayed ownership history keep their localized labels", () => {
  const status = freshness({
    indexedSlot: 123,
    indexedAt: 1,
    ageMs: 600_000,
    backlog: 0,
    scanning: false,
    historyError: "RPC HTTP 403",
    lastError: null,
    lastErrorAt: null,
    running: false,
    pool: null,
  }).text
  for (const [locale, paid, delayed] of [
    [
      "ja",
      "有料チケット · NFT #12",
      "保有者の取得：スロット 123、10分前 · 履歴の取得を一時停止（RPCが接続を拒否）",
    ],
    [
      "zh-CN",
      "付费票 · NFT #12",
      "持有人读取于槽位 123，10 分钟前 · 历史记录暂停更新（RPC 拒绝了连接）",
    ],
    [
      "ko",
      "유료 티켓 · NFT #12",
      "소유자 조회: 슬롯 123, 10분 전 · 기록 업데이트 일시 중지(RPC가 연결을 거부함)",
    ],
  ] as const) {
    expect(message(`Paid ticket · NFT ${nftLabel(12)}`, locale)).toBe(paid)
    expect(message(status, locale)).toBe(delayed)
  }
})
