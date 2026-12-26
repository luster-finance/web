import { expect, mock, test } from "bun:test"

import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"

import { drawPrice } from "../../src/gacha/draw-price"
import { sol } from "../../src/gacha/purchase-view"

await mock.module("next/navigation", () => ({ notFound() {} }))
await mock.module("../../src/i18n/server", () => ({
  requestDisplay: async () => ({
    locale: "ja",
    currency: "JPY",
    rates: null,
    rateDate: null,
    linkedLocale: true,
  }),
}))
let rentReturns = false
await mock.module("../../src/gacha/rent-return.server", () => ({
  requestRentReturn: async () => rentReturns,
}))
await mock.module("../../src/site", () => ({
  Screen: ({ children }: { children: ReactNode }) => children,
}))
const { default: Page } = await import("../../src/app/(site)/coins/[serial]/page")

test("the coin's own page shows the price and network cost before its draw link", async () => {
  for (const [returned, name] of [
    [false, "+ 費用(返金なし)"],
    [true, "+ 費用(一部は戻る)"],
  ] as const) {
    rentReturns = returned
    const html = renderToStaticMarkup(await Page({ params: Promise.resolve({ serial: "10" }) }))
    const row = html.indexOf('id="coin-draw-cost"')
    const link = html.indexOf('aria-describedby="coin-draw-cost"')
    expect(row).toBeGreaterThan(-1)
    expect(link).toBeGreaterThan(row)
    const shown = html.slice(row, link)
    expect(shown).toContain(sol(drawPrice()!))
    expect(shown).toContain(name)
    expect(shown).toContain('class="draw-cost-fee"')
  }
})
