import { expect, mock, test } from "bun:test"

import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"

import { message } from "../../src/i18n/messages"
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
await mock.module("../../src/site", () => ({
  Screen: ({ children }: { children: ReactNode }) => children,
}))
const { default: Page } = await import("../../src/app/(site)/coins/[serial]/page")

test("the coin's first HTML shows a reference price and Market back link without a draw control", async () => {
  const prices = { en: "¥300", ja: "￥300", "zh-CN": "JP¥300", ko: "JP¥300" }
  for (locale of locales) {
    const html = renderToStaticMarkup(await Page({ params: Promise.resolve({ serial: "10" }) }))
    expect(html, locale).toContain(`<b data-jpy="300">${prices[locale]}</b>`)
    expect(html, locale).toContain(message("gacha value, demo", locale))
    expect(html, locale).toContain(`href="/market?lang=${locale}">← `)
    expect(html, locale).toContain(message("Market", locale))
    expect(html, locale).not.toContain(message("Draw now", locale))
    expect(html, locale).not.toMatch(/coin-draw-cost|data-free-draw|class="pack-link"/)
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
