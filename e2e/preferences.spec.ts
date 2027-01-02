import { expect } from "@playwright/test"
import { Keypair } from "@solana/web3.js"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"

import { sampleCost } from "../scripts/pr-preview/purchase-scenarios"
import { drawPrice } from "../src/gacha/draw-price"
import { aboutSol, sol } from "../src/gacha/purchase-view"
import { message } from "../src/i18n/messages"
import { SiteLinks } from "../src/site-links"
import { expectCoinOwnership } from "./coin-ownership"
import { displayTest } from "./display-worker"
import { savedPurchase, savePurchases } from "./saved-purchase"
import { languageRow, openLanguageMenu, openMenu } from "./site-menu"
import { test } from "./test"
import { injectWallet } from "./wallet"

test("keyboard focus moves from sign in to the language menu and back", async ({ page }) => {
  await page.goto("/?lang=en")
  const signIn = page.getByRole("banner").getByRole("button", { name: "Sign in", exact: true })
  await expect(signIn).toHaveJSProperty("innerText", "Sign in", { timeout: 5000 })
  const menu = page.getByRole("button", { name: "Menu", exact: true })
  await expect(menu).toBeEnabled()
  await expect(menu).toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
  await expect(menu).toHaveCSS("border-top-width", "0px")
  await expect(menu).toHaveCSS("box-shadow", "none")
  await expect(menu).toHaveCSS("width", "40px")
  await expect(menu).toHaveCSS("height", "40px")
  await expect(menu).toHaveCSS("outline-style", "none")
  await expect(menu).toHaveAttribute("aria-expanded", "false")
  await signIn.focus()
  await page.keyboard.press("Tab")
  await expect(menu).toBeFocused()
  await expect(menu).toHaveCSS("outline-style", "solid")
  await expect(menu).toHaveCSS("outline-width", "2px")
  for (const key of ["Enter", "Space"]) {
    await page.keyboard.press(key)
    await expect(menu).toHaveAttribute("aria-expanded", "true")
    await expect(menu).toHaveCSS("border-top-width", "0px")
    await expect(menu).toHaveCSS("box-shadow", "none")
    await expect(page.getByRole("menuitem", { name: /^Docs/ })).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(menu).toHaveAttribute("aria-expanded", "false")
    await expect(menu).toBeFocused()
  }
  await page.keyboard.press("Shift+Tab")
  await expect(signIn).toBeFocused()
})

displayTest(
  "a published menu link opens in a new tab and restores Menu focus",
  async ({ page, context, displayURL }) => {
    const href = "https://example.test/published-document"
    const fixture = renderToStaticMarkup(
      createElement(SiteLinks, {
        display: { locale: "en", currency: "USD", rates: null, rateDate: null },
        links: [{ label: "Published document", href }],
        placement: "menu",
      }),
    )
    await context.route(href, (route) => route.fulfill({ body: "Published document" }))
    await page.goto(displayURL + "/?lang=en")
    const trigger = page.getByRole("button", { name: "Menu", exact: true })
    const panel = page.getByRole("menu", { name: "Menu", exact: true })
    await openMenu(page)
    await expect(panel.getByRole("menuitem", { name: /^Docs/ })).toBeFocused()
    await panel.evaluate(
      (element, markup) => element.insertAdjacentHTML("beforeend", markup),
      fixture,
    )
    const link = panel.getByRole("menuitem", { name: "Published document (opens in a new tab)" })
    await expect(panel).toHaveCSS("transform", "none")
    const [row, arrow] = await Promise.all([
      link.boundingBox(),
      link.locator("[aria-hidden=true]").boundingBox(),
    ])
    expect(row!.height).toBe(56)
    expect(row!.x + row!.width - arrow!.x - arrow!.width).toBeCloseTo(16, 0)
    await expect(panel.locator("button").getByText("↗")).toHaveCount(0)

    for (const input of ["keyboard", "pointer"]) {
      if (input === "keyboard") {
        await page.keyboard.press("ArrowUp")
        await expect(link).toBeFocused()
      } else {
        await openMenu(page)
      }
      const [popup] = await Promise.all([
        context.waitForEvent("page"),
        input === "keyboard" ? page.keyboard.press("Space") : link.click(),
      ])
      await expect(popup).toHaveURL(href)
      await expect(panel).toBeHidden()
      await expect(trigger).toBeFocused()
      await popup.close()
    }
  },
)

test("all four language choices survive navigation, reload and a visit without lang", async ({
  page,
}) => {
  await page.goto("/?lang=ko")
  const root = page.locator("html")
  const panel = page.locator("#site-menu-panel")
  const menu = page.locator(".menu-trigger")
  const nav = page.locator("#main-navigation")
  const market = nav.locator('a[data-locale-path="/market"]')
  for (const [locale, name, marketLabel, currency] of [
    ["en", "English", "Market", "USD"],
    ["ja", "日本語", "マーケット", "JPY"],
    ["zh-CN", "简体中文", "市场", "CNY"],
    ["ko", "한국어", "마켓", "KRW"],
  ] as const) {
    await openLanguageMenu(page)
    const choice = panel.getByRole("menuitem", { name, exact: true })
    await expect(choice).toHaveAttribute("lang", locale)
    await choice.click()
    await expect(menu).toHaveAttribute("aria-expanded", "false")
    await expect(menu).toBeFocused()
    await expect(root).toHaveAttribute("lang", locale)
    await expect(root).toHaveAttribute("data-currency", currency)
    await expect(market).toHaveText(marketLabel)
    await expect(nav.locator('a[data-locale-path="/"]')).toHaveAttribute("aria-current", "page")
    await expect(page.locator("#content #m-stage")).toBeVisible()
    await market.click()
    await expect(page).toHaveURL("/market?lang=" + locale)
    await page.reload()
    await expect(root).toHaveAttribute("lang", locale)
    await page.locator("#content:not([data-pending]) .market-catalog a.prize").first().click()
    await expect(page).toHaveURL(/\/coins\/\d+\?lang=/)
    await expect(root).toHaveAttribute("lang", locale)
    await nav.locator('a[data-locale-path="/profile"]').click()
    await expect(page).toHaveURL("/profile?lang=" + locale)
    await expect(page.locator("#content .profile h1")).toBeVisible()
    await page.reload()
    await expect(root).toHaveAttribute("lang", locale)
    await expect(market).toHaveText(marketLabel)
    await nav.locator('a[data-locale-path="/"]').click()
    await expect(page).toHaveURL("/?lang=" + locale)
    await expect(page.locator("#content #m-stage")).toBeVisible()
    await page.goto("/")
    await expect(root).toHaveAttribute("lang", locale)
    await expect(market).toHaveText(marketLabel)
    await openLanguageMenu(page)
    await expect(choice).toHaveCount(0)
    await page.keyboard.press("Escape")
  }
  await page.goto("/?lang=ja")
  await expect(root).toHaveAttribute("lang", "ja")
  await page.goto("/")
  await expect(root).toHaveAttribute("lang", "ko")
})

test("the shared footer opens the legal pages for the current language in a new tab", async ({
  page,
}) => {
  const lp = "https://luster.finance"
  const footer = page.getByRole("contentinfo")
  for (const path of ["/", "/profile", "/coins/01", "/market"]) {
    await page.goto(path + "?lang=en")
    for (const name of ["Terms", "Privacy"]) {
      await expect(
        footer.getByRole("link", { name: `${name} (opens in a new tab)` }),
      ).toHaveAttribute("href", `${lp}/${name.toLowerCase()}`)
    }
  }
  for (const [language, terms, privacy, prefix] of [
    ["简体中文", "使用条款", "隐私政策", ""],
    ["한국어", "이용약관", "개인정보 처리방침", ""],
    ["日本語", "利用規約", "プライバシー", "/ja"],
  ]) {
    await openLanguageMenu(page)
    await page.locator("#site-menu-panel").getByRole("menuitem", { name: language }).click()
    await expect(footer.getByRole("link", { name: terms })).toHaveAttribute(
      "href",
      lp + prefix + "/terms",
    )
    await expect(footer.getByRole("link", { name: privacy })).toHaveAttribute(
      "href",
      lp + prefix + "/privacy",
    )
  }
  for (const [name, path] of [
    ["利用規約", "/ja/terms"],
    ["プライバシー", "/ja/privacy"],
  ]) {
    const link = footer.getByRole("link", { name: `${name} （新しいタブで開く）` })
    await page.context().route(lp + path, (route) => route.fulfill({ body: name }))
    await link.focus()
    await expect(link).toBeFocused()
    const [legalPage] = await Promise.all([page.waitForEvent("popup"), link.press("Enter")])
    await expect(legalPage).toHaveURL(lp + path)
    expect(await legalPage.evaluate(() => window.opener)).toBeNull()
    await expect(page).toHaveURL("/market?lang=ja")
    await legalPage.close()
  }
})

test("a modified Market card click uses the selected language in a new tab", async ({ page }) => {
  await page.goto("/market?lang=en")
  const owl = page.locator('.prize[data-serial="1"]')
  await expect(owl).toHaveAttribute("href", "/coins/01?lang=en")
  await openLanguageMenu(page)
  await page.locator("#site-menu-panel").getByRole("menuitem", { name: "日本語" }).click()
  await expect(page).toHaveURL("/market?lang=ja")
  await expect(owl).toHaveAttribute("href", "/coins/01?lang=ja")
  const [detail] = await Promise.all([
    page.context().waitForEvent("page"),
    owl.click({ modifiers: ["ControlOrMeta"] }),
  ])
  await expect(detail).toHaveURL("/coins/01?lang=ja")
  await expect(detail.locator("html")).toHaveAttribute("lang", "ja")
  await expect(detail.getByRole("tab", { name: "発行・保有情報" })).toBeVisible()
  await expect(detail.locator("#coin-page h1")).toHaveText("Theron Owl")
  await expect(page).toHaveURL("/market?lang=ja")
  await detail.close()
})

test("localized URLs serve a translated document, canonical and alternates without JavaScript", async ({
  request,
}) => {
  for (const [locale, title] of [
    ["en", "Market"],
    ["ja", "マーケット"],
    ["zh-CN", "市场"],
    ["ko", "마켓"],
  ]) {
    const r = await request.get("/?lang=" + locale, {
      headers: { "Accept-Language": "fr", Cookie: "luster_locale=ko" },
    })
    const html = await r.text()
    expect(html).toContain('<html lang="' + locale + '"')
    expect(html).toContain(
      'data-currency="' + { en: "USD", ja: "JPY", "zh-CN": "CNY", ko: "KRW" }[locale] + '"',
    )
    // The pack keeps one name in every language; the navigation shows the document is translated.
    expect(html).toContain('<h1 id="machine-title">Luster Coin Pack</h1>')
    expect(html).toContain('<span data-copy="Market">' + title)
    expect(html).toContain('hrefLang="x-default"')
    expect(r.headers()["cache-control"]).toContain("private")
  }
})

displayTest(
  "first visits use the browser language for prize prices, and the price of a draw stays in SOL",
  async ({ browser, displayURL }) => {
    for (const [language, locale, currency, owl] of [
      ["en-JP", "en", "USD", "$1.65"],
      ["ja-US", "ja", "JPY", "￥300"],
      ["zh-CN", "zh-CN", "CNY", "CN¥12.00"],
      ["ko-KR", "ko", "KRW", "₩2,250"],
    ]) {
      const context = await browser.newContext({ locale: language })
      try {
        const page = await context.newPage()
        await page.goto(displayURL)
        await expect(page.locator("html")).toHaveAttribute("lang", locale)
        await expect(page.locator("html")).toHaveAttribute("data-currency", currency)
        await expect(page.locator("#m-price")).toHaveText(sol(drawPrice()!))
        await expect(page.locator('[data-serial="10"] .prize-row b')).toHaveText(owl)
        expect((await context.cookies()).some((cookie) => cookie.name === "luster_currency")).toBe(
          false,
        )
      } finally {
        await context.close()
      }
    }
  },
)

displayTest(
  "the keyboard reaches the languages in the menu and can select with Enter or Space",
  async ({ browser, displayURL }) => {
    const context = await browser.newContext({
      baseURL: displayURL,
      locale: "ko-KR",
      extraHTTPHeaders: { "CF-IPCountry": "US" },
      viewport: { width: 390, height: 844 },
    })
    const page = await context.newPage()
    await page.goto("/")
    const html = page.locator("html")
    const trigger = page.locator(".menu-trigger")
    await expect(html).toHaveAttribute("lang", "ko")
    await expect(html).toHaveAttribute("data-currency", "KRW")
    await expect(trigger).toHaveAttribute("aria-haspopup", "menu")
    await expect(trigger).toHaveAttribute("aria-expanded", "false")
    await trigger.press("Space")
    await expect(trigger).toHaveAttribute("aria-expanded", "true")
    const menu = page.getByRole("menu")
    const rows = menu.getByRole("menuitem")
    const language = languageRow(page)
    const choices = menu.getByRole("group", { name: "언어" }).getByRole("menuitem")
    await expect(rows.first()).toBeFocused()
    // The closed languages are not among the rows that keys reach.
    await page.keyboard.press("ArrowUp")
    await expect(language).toBeFocused()
    await expect(language).toHaveAttribute("aria-expanded", "false")
    await expect(choices).toHaveCount(0)
    await page.keyboard.press("ArrowDown")
    await expect(rows.first()).toBeFocused()
    await page.keyboard.press("End")
    await expect(language).toBeFocused()
    await page.keyboard.press("Enter")
    await expect(language).toHaveAttribute("aria-expanded", "true")
    await expect(language).toBeFocused()
    await expect(choices).toHaveText(["English", "日本語", "简体中文"])
    await page.keyboard.press("End")
    await expect(choices.last()).toBeFocused()
    await page.keyboard.press("Enter")
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN")
    await expect(page.locator("h1")).toHaveText("Luster Coin Pack")
    await expect(page.locator("#main-navigation a").nth(1)).toHaveText("市场")
    await expect(html).toHaveAttribute("data-currency", "CNY")
    await expect(menu).toBeHidden()
    await expect(trigger).toBeFocused()
    await trigger.press("ArrowDown")
    await expect(rows.first()).toBeFocused()
    await page.keyboard.press("End")
    await expect(language).toHaveAttribute("aria-expanded", "false")
    await page.keyboard.press("Space")
    await page.keyboard.press("ArrowDown")
    await page.keyboard.press("ArrowDown")
    await expect(menu.getByRole("menuitem", { name: "日本語" })).toBeFocused()
    await page.keyboard.press("Space")
    await expect(menu).toBeHidden()
    await expect(trigger).toBeFocused()
    await expect(html).toHaveAttribute("data-currency", "JPY")
    // Values follow the chosen currency. The price is SOL in every language.
    await expect(page.locator(".rate-range").first()).toContainText(/[¥￥]/)
    await expect(page.locator("#m-price")).toHaveText(sol(drawPrice()!))
    await trigger.press("ArrowDown")
    await expect(menu).toBeVisible()
    await expect(rows.first()).toBeFocused()
    await page.keyboard.press("End")
    await page.keyboard.press("Home")
    await expect(rows.first()).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(menu).toBeHidden()
    await expect(trigger).toBeFocused()
    await trigger.click()
    // The heading is behind the menu here, so the press lands on the empty middle of the header.
    await page.locator(".bar").click({ position: { x: 150, y: 20 } })
    await expect(menu).toBeHidden()
    await expect(trigger).toBeFocused()
    const cookies = await context.cookies()
    expect(cookies).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "luster_locale", value: "ja" })]),
    )
    expect(cookies.some((cookie) => cookie.name === "luster_currency")).toBe(false)
    await page.close()
    const revisit = await context.newPage()
    await revisit.goto("/profile")
    await expect(revisit.locator("h1")).toHaveText("マイページ")
    await expect(revisit.locator("html")).toHaveAttribute("data-currency", "JPY")
    await context.close()
  },
)

displayTest(
  "on a desktop the panel shares the right edge of the menu button",
  async ({ page, displayURL }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(displayURL + "/?lang=en")
    const trigger = page.getByRole("button", { name: "Menu", exact: true })
    await expect(trigger).toHaveAttribute("aria-controls", "site-menu-panel")
    await openMenu(page)
    const menu = page.getByRole("menu", { name: "Menu", exact: true })
    await expect(menu.getByRole("menuitem")).toHaveCount(5)
    for (const row of await menu.getByRole("menuitem").all())
      expect(await row.evaluate((el: HTMLElement) => el.offsetHeight)).toBe(56)
    await expect(menu).toHaveCSS("transform", "none")
    const [button, panel] = [await trigger.boundingBox(), await menu.boundingBox()]
    expect(panel!.x + panel!.width).toBeCloseTo(button!.x + button!.width, 0)
    expect(panel!.width).toBe(320)
    expect(panel!.y).toBeGreaterThan(button!.y + button!.height)
    await page.mouse.click(4, 24)
    await expect(menu).toBeHidden()
    await expect(trigger).toBeFocused()
  },
)

test("changing the language reformats an existing Profile pull timestamp", async ({ page }) => {
  const wallet = Keypair.generate()
  await injectWallet(page, wallet, {
    beforeSign: () => {
      throw new Error("Read-only test")
    },
  })
  const at = Date.UTC(2026, 10, 20, 10, 30)
  const address = wallet.publicKey.toBase58()
  await savePurchases(page, address, [savedPurchase(address, { serial: 62, at })])
  await page.route("https://api.devnet.solana.com/**", (route) => {
    const { id, method } = route.request().postDataJSON() as { id: unknown; method: string }
    // The browser's shared fixture supplies rent. This test only supplies a balance for the injected wallet.
    if (method !== "getBalance") return route.fallback()
    return route.fulfill({
      json: {
        jsonrpc: "2.0",
        id,
        result: { context: { slot: 1 }, value: 100000000 },
      },
    })
  })
  await page.goto("/profile?lang=ja&signer=injected")
  await page.locator(".account button").click()
  const fee = page.locator("#profile-draw-cost .draw-cost-fee:not(:has(.sk))")
  const cost = aboutSol(sampleCost())
  await page.locator("label:has(input[value=pulls])").click()
  const timestamp = page.locator("#p-pulls time")
  const label = (locale: string) =>
    page.evaluate(
      ({ locale, at }) =>
        new Date(at).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" }),
      { locale, at },
    )
  await expect(timestamp).toHaveText(await label("ja"))
  await expect(fee).toHaveText(message(cost, "ja"))
  await openLanguageMenu(page)
  await page.locator("#site-menu-panel").getByRole("menuitem", { name: "English" }).click()
  await expect(timestamp).toHaveText(await label("en"))
  await expect(fee).toHaveText(message(cost, "en"))
})

test("each alternate leads to a self-canonical document in the advertised language", async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({ baseURL, locale: "ja-JP", javaScriptEnabled: false })
  try {
    const page = await context.newPage()
    for (const path of ["/", "/market", "/profile", "/coins/10"]) {
      await page.goto(path)
      for (const locale of ["en", "ja", "zh-CN", "ko"]) {
        const href = await page
          .locator(`link[rel=alternate][hreflang="${locale}"]`)
          .getAttribute("href")
        expect(href).toBe("https://testnet.luster.finance" + path + "?lang=" + locale)
        const url = new URL(href!)
        await page.goto(url.pathname + url.search)
        await expect(page.locator("html")).toHaveAttribute("lang", locale)
        await expect(page.locator("link[rel=canonical]")).toHaveAttribute("href", url.href)
      }
    }
  } finally {
    await context.close()
  }
})

displayTest.describe("ECB outage", () => {
  displayTest.use({ fxAvailable: false })
  displayTest("shows the original yen price", async ({ page, displayURL }) => {
    await page.goto(displayURL + "/?lang=en")
    await expect(page.locator('[data-serial="10"] .prize-row b')).toHaveText("¥300")
    await expect(page.locator("#m-action").getByRole("button", { name: "Draw now" })).toBeEnabled()
  })
})

test("retired links retain the explicit language and signer", async ({ page }) => {
  for (const [path, search, lang, body] of [
    ["/pay?lang=ja&signer=injected", "?lang=ja&signer=injected", "ja", "マーケット"],
    ["/coins/01?lang=ko", "?lang=ko", "ko", "뽑기 참고가"],
  ]) {
    await page.goto(path)
    expect(new URL(page.url()).search).toBe(search)
    await expect(page.locator("html")).toHaveAttribute("lang", lang)
    await expect(
      page.locator(path.startsWith("/coins/") ? "#coin-page" : ".market-catalog"),
    ).toContainText(body)
  }
})

displayTest(
  "fiat range text clears the odds bars on narrow screens",
  async ({ page, displayURL }) => {
    for (const width of [360, 390]) {
      await page.setViewportSize({ width, height: 844 })
      for (const locale of ["en", "ja", "zh-CN", "ko"]) {
        await page.goto(displayURL + "/?lang=" + locale)
        await page.locator(".account button").waitFor()
        await page.locator(".odds summary").click()
        const gaps = await page.locator(".odds li").evaluateAll((rows) =>
          rows.map((row) => {
            const text = document.createRange()
            text.selectNodeContents(row.querySelector(".rate-range")!)
            return (
              row.querySelector(".rate-bar")!.getBoundingClientRect().left -
              text.getBoundingClientRect().right
            )
          }),
        )
        expect(Math.min(...gaps)).toBeGreaterThanOrEqual(6)
      }
    }
  },
)

test.describe(() => {
  // Phones use overlay scrollbars; desktop Chromium on Linux would reserve a 15px scrollbar gutter (see header.spec.ts).
  test.use({ isMobile: true, hasTouch: true })
  test("mobile header labels fit their links without crowding the other controls", async ({
    page,
  }) => {
    for (const width of [360, 390]) {
      await page.setViewportSize({ width, height: 844 })
      for (const lang of ["ja", "zh-CN", "ko", "en"]) {
        await page.goto("/?lang=" + lang)
        await page.locator(".account button").waitFor()
        await page.evaluate(() => document.fonts.ready)
        const nav = page.locator(".bar nav")
        await expect(nav).toBeVisible()
        for (const link of await nav.getByRole("link").all()) {
          const box = await link.boundingBox()
          expect(box!.width).toBeGreaterThanOrEqual(Math.floor(width / 3))
          expect(box!.height).toBeGreaterThanOrEqual(44)
        }
      }
    }
  })
})

test("each Japanese chart range keeps space around its full label", async ({ page }) => {
  for (const width of [360, 390, 1440]) {
    await page.setViewportSize({ width, height: 844 })
    await page.goto("/?coin=79&lang=ja")
    const chart = page.getByRole("figure")
    await expect(chart.locator(".chart-ranges button")).toHaveText(["7日", "30日", "全期間"])
    await page.evaluate(() => document.fonts.ready)
    for (const button of await chart.locator(".chart-ranges button").all()) {
      await button.click()
      await expect(button).toHaveAttribute("aria-pressed", "true")
      const layout = await button.evaluate((el) => {
        const box = el.getBoundingClientRect()
        const text = document.createRange()
        text.selectNodeContents(el)
        const label = text.getBoundingClientRect()
        const group = el.closest(".chart-ranges")!
        return {
          padding: Math.min(label.left - box.left, box.right - label.right),
          lines: text.getClientRects().length,
          fits: group.scrollWidth === group.clientWidth,
        }
      })
      expect(layout.padding).toBeGreaterThanOrEqual(12)
      expect(layout.lines).toBe(1)
      expect(layout.fits).toBe(true)
    }
  }
})

// If this breaks, the page shows one coin in two currencies, and a buyer can misread its price.
displayTest(
  "changing the language rewrites the price chart as a reload shows it, in the chosen range",
  async ({ page, displayURL }) => {
    await page.clock.setFixedTime("2026-12-20T03:00:00Z")
    // The chart draws sample prices. Nothing here needs the index.
    await page.route("**/api/v3/**", (route) => route.fulfill({ status: 503, json: {} }))
    const chart = page.getByRole("figure")
    const open = async (locale: string) => {
      await page.goto(`${displayURL}/coins/51?lang=${locale}`)
      await chart.locator(".chart-ranges button").first().click()
    }
    const read = () =>
      chart.evaluate((figure) => ({
        name: figure.ariaLabel,
        text: [
          ...figure.querySelectorAll(".chart-read, .chart-ref, .chart-gutter span, .chart-foot"),
        ].map((part) => part.textContent),
        range: figure.querySelector("[aria-pressed=true]")?.textContent,
      }))
    const values = { en: "$11.00", ja: "￥2,000", "zh-CN": "CN¥80.00", ko: "₩15,000" }
    const reloaded: Record<string, unknown> = {}
    for (const [locale, value] of Object.entries(values)) {
      await open(locale)
      await expect(chart.locator(".chart-ref")).toContainText(value)
      reloaded[locale] = await read()
    }
    await open("en")
    const line = (await chart.locator(".chart-line").elementHandle())!
    for (const locale of ["ko", "ja", "zh-CN", "en"]) {
      await openLanguageMenu(page)
      await page.locator(`#site-menu-panel [role=menuitem][lang="${locale}"]`).click()
      await expect(page.locator("html")).toHaveAttribute("lang", locale)
      expect(await read()).toEqual(reloaded[locale])
    }
    expect(await line.evaluate((path) => path.isConnected)).toBe(true)
  },
)

test("the coin sheet keeps both mobile gutters in every language", async ({ page }) => {
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 844 })
    for (const locale of ["en", "ja", "zh-CN", "ko"]) {
      await page.goto("/?coin=77&lang=" + locale)
      await expect(page.locator(".chart-foot")).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      const geometry = await page.locator(".coin-info").evaluate((info) => {
        // Classic scrollbars occupy part of the sheet on Linux. Measure its usable content area.
        const sheet = info.closest("dialog")!
        const body = info.closest(".sheet-body")!
        const contentLeft = body.getBoundingClientRect().left + body.clientLeft
        const contentRight = contentLeft + body.clientWidth
        const { left, right } = info.querySelector(".coin-top")!.getBoundingClientRect()
        const actual = sheet.querySelector("h2")!
        const imageBottom = Math.max(
          sheet.querySelector(".coin-photo")!.getBoundingClientRect().bottom,
          sheet.querySelector(".coin-photo img")!.getBoundingClientRect().bottom,
        )
        return {
          left: left - contentLeft,
          right: contentRight - right,
          fullTitle: actual.scrollWidth <= actual.clientWidth,
          chartFits: info.scrollWidth <= info.clientWidth,
          imageToRarity: info.querySelector(".coin-top")!.getBoundingClientRect().top - imageBottom,
        }
      })
      expect(geometry).toMatchObject({
        left: 16,
        right: 16,
        fullTitle: true,
        chartFits: true,
      })
      expect(geometry.imageToRarity).toBeLessThanOrEqual(24)
      const dialog = page.locator("dialog[open]")
      const titleClearsClose = await dialog.evaluate((sheet) => {
        sheet.querySelector(".sheet-body")!.scrollTop = 314
        const close = sheet.querySelector(".sheet-close")!.getBoundingClientRect()
        const range = document.createRange()
        range.selectNodeContents(sheet.querySelector("h2")!)
        const lines = [...range.getClientRects()]
        return (
          lines.length <= 2 &&
          lines.every(
            (line) =>
              line.right + 4 <= close.left ||
              line.top >= close.bottom + 4 ||
              line.bottom + 4 <= close.top,
          )
        )
      })
      expect(titleClearsClose).toBe(true)
      await expect(dialog.getByRole("heading", { level: 2 })).toHaveText(
        "Canareggia Mandorla Ducat",
      )
      await dialog.locator(".sheet-close").click()
      await expect(dialog).toHaveCount(0)
    }
  }
})

displayTest.describe("inventory before the first successful index run", () => {
  displayTest.use({ emptyIndex: true })
  const unavailable = "The index could not update. Try again in a moment."
  displayTest(
    "a failed scheduled read reports an exception and leaves the index uninitialized",
    async ({ request, displayTarget }) => {
      const result = await displayTarget.harness!.getWorker().scheduled({ cron: "* * * * *" })
      expect(result.outcome).toBe("exception")
      const inventory = await request.get(displayTarget.url + "/api/v3/inventory?limit=1")
      expect(inventory.headers()["x-test-rpc-authenticated"]).toBe("true")
      expect((await inventory.json()).index).toMatchObject({
        lastError: unavailable,
        indexedAt: null,
        indexedSlot: null,
      })
    },
  )
  displayTest(
    "the built Worker reaches the authenticated RPC and preserves its failed read",
    async ({ request, displayURL }) => {
      const response = await request.post(displayURL + "/api/v3/refresh")
      expect(response.status()).toBe(502)
      expect(response.headers()["x-test-rpc-authenticated"]).toBe("true")
      expect(await response.json()).toEqual({ error: unavailable, code: "upstream" })
      const inventory = await request.get(displayURL + "/api/v3/inventory?limit=1")
      expect((await inventory.json()).index).toMatchObject({
        lastError: unavailable,
        indexedAt: null,
        indexedSlot: null,
      })
    },
  )
  displayTest(
    "unread stock fits the card and coin 79 has no action gap",
    async ({ page, request, displayURL }) => {
      const detail = await request.get(displayURL + "/api/v3/assets/79")
      expect(detail.status()).toBe(200)
      expect(await detail.json()).toMatchObject({
        index: { indexedAt: null },
        asset: { serial: 79, indexed: false },
      })
      for (const width of [360, 390, 1440]) {
        await page.setViewportSize({ width, height: 844 })
        for (const path of ["/?lang=ja", "/?coin=79&lang=ja"]) {
          await page.goto(displayURL + path)
          const stock = page.locator("#m-left")
          await expect(stock).toHaveText("—")
          await page.evaluate(() => document.fonts.ready)
          expect(
            await stock.evaluate((el) => {
              const text = document.createRange()
              text.selectNodeContents(el)
              const column = el.parentElement!.getBoundingClientRect()
              const price = el.parentElement!.nextElementSibling!.getBoundingClientRect()
              const card = el.closest(".machine")!.getBoundingClientRect()
              return (
                text.getBoundingClientRect().right <= column.right + 1 &&
                column.right <= price.left &&
                price.right <= card.right &&
                document.documentElement.scrollWidth <= innerWidth
              )
            }),
          ).toBe(true)
          if (path.includes("coin=")) {
            const dialog = page.getByRole("dialog", { name: "Rialva Mandorla Ducat" })
            await expectCoinOwnership(dialog, "保有者を確認できません")
            await expect(dialog.locator(".sheet-actions")).toHaveCount(0)
            const gap = await dialog
              .locator(".chart-slot")
              .evaluate(
                (el) =>
                  el.getBoundingClientRect().top -
                  el.parentElement!.querySelector(".coin-price")!.getBoundingClientRect().bottom,
              )
            expect(gap).toBeLessThanOrEqual(16)
          }
        }
      }
    },
  )
})

test("coin 79's sheet names its kind and its recorded mint in each language", async ({ page }) => {
  const pool = "EUr22n9XtnfKPqJoZCQNj4W1fLQ3TEY5QHpWQ3t9svsr"
  const signature =
    "61pbatrStEuuvaxo6G7fnUtz1Krt5pYDLGFyoAGxFjYHk1eK1ueSXUrMgEyNFgN3DQAFLAn9WWBWtGcZFmpZEgAQ"
  await page.route("**/api/v3/assets/79", (route) =>
    route.fulfill({
      json: {
        pool,
        index: { indexedAt: 1796914897102 },
        asset: {
          serial: 79,
          id: "9rn7bFbJE5MXjTNAxTKVypgPw8ERgPLo9feRNLgBHVbs",
          minted: true,
          inEscrow: true,
          owner: pool,
        },
        history: [
          {
            kind: "create",
            from: null,
            to: pool,
            slot: 531159634,
            blockTime: 1796813605,
            signature,
          },
        ],
      },
    }),
  )
  for (const [locale, coin, kind, recipient] of [
    ["en", "Gold ducat", "Mint", "Pool"],
    ["ja", "金 ドゥカート", "発行", "プール"],
    ["zh-CN", "金 杜卡特", "铸造", "奖池"],
    ["ko", "금 두카트", "발행", "풀"],
  ] as const) {
    await test.step(locale, async () => {
      const path = `/?coin=79&lang=${locale}`
      await page.goto(path)
      await expect(page).toHaveURL(path)
      const dialog = page.getByRole("dialog", { name: "Rialva Mandorla Ducat" })
      await expectCoinOwnership(dialog, message("In the pool", locale))
      // The text itself is "Ducat" in English. CSS lowercases it, which only innerText reads.
      await expect(dialog.locator(".coin-kind")).toHaveText(coin, { useInnerText: true })
      await expect(dialog.locator(".sheet-actions")).toHaveCount(0)
      const draw = { name: message("Draw now", locale), exact: true, includeHidden: true }
      await expect(dialog.getByRole("button", draw)).toHaveCount(0)
      await expect(dialog.getByRole("link", draw)).toHaveCount(0)
      const activity = dialog.getByRole("tab", { name: message("Activity", locale), exact: true })
      await activity.click()
      await expect(activity).toHaveAttribute("aria-selected", "true")
      await expect(page).toHaveURL(path)
      const row = dialog.getByRole("tabpanel").getByRole("rowgroup").getByRole("row")
      await expect(row.getByText(kind, { exact: true })).toBeVisible()
      await expect(row.getByRole("link", { name: new RegExp(`^${recipient}`) })).toHaveAttribute(
        "href",
        `https://explorer.solana.com/address/${pool}?cluster=devnet`,
      )
      await expect(
        row.getByRole("link", { name: message("activity.transaction", locale), exact: true }),
      ).toHaveAttribute("href", `https://explorer.solana.com/tx/${signature}?cluster=devnet`)
    })
  }
})
