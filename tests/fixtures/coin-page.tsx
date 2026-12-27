import { expect, mock, test } from "bun:test"

import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"

import { drawPrice } from "../../src/gacha/draw-price"
import { sol } from "../../src/gacha/purchase-view"
import { currencyFor, locales, type Locale } from "../../src/i18n/preferences"
import { assets } from "../../src/inventory/v3"

await mock.module("next/navigation", () => ({ notFound() {} }))
let locale: Locale = "ja"
let linkedLocale = true
await mock.module("../../src/i18n/server", () => ({
  requestDisplay: async () => ({
    locale,
    currency: currencyFor(locale),
    rates: null,
    rateDate: null,
    linkedLocale,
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

// If this breaks, a visitor who changes the language on a coin's page sees two languages until a reload.
test("every coin's page marks the same words and prices for translation in every language", async () => {
  linkedLocale = false
  // Changing the language writes only the marked parts again, each from its mark. So the rest must not differ.
  const unwritten = async (serial: number) => {
    const html = renderToStaticMarkup(
      await Page({ params: Promise.resolve({ serial: String(serial) }) }),
    )
    return new HTMLRewriter()
      .on("[data-copy], [data-jpy]", { element: (marked) => void marked.setInnerContent("") })
      .on("[data-i-attr]", {
        element(marked) {
          const sources = marked.getAttribute("data-i-attr")!.replaceAll("&quot;", '"')
          for (const name of Object.keys(JSON.parse(sources))) marked.removeAttribute(name)
        },
      })
      .transform(html)
  }
  for (const { serial } of assets) {
    locale = "en"
    const english = await unwritten(serial)
    expect(english).toContain("data-copy")
    for (locale of locales)
      expect(await unwritten(serial), `coin ${serial}, ${locale}`).toBe(english)
  }
})
