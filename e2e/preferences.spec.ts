import { expect, test, type Page } from "@playwright/test"
import { Connection, Keypair } from "@solana/web3.js"

import { clusters } from "../src/catalog"
import { paidInventoryAddress, program, programId } from "../src/contracts/coin-nft"
import { quote } from "../worker/quote"
import { displayTest } from "./display-worker"
import { injectWallet } from "./wallet"

async function openPreferences(page: Page) {
  const menu = page.locator("#menu-toggle")
  if ((await menu.isVisible()) && (await menu.getAttribute("aria-expanded")) !== "true")
    await menu.click()
  await page.locator(".pref-trigger").click()
}
test("localized URLs serve a translated document, canonical and alternates without JavaScript", async ({
  request,
}) => {
  for (const [locale, title] of [
    ["en", "Demo Edition"],
    ["ja", "デモエディション"],
    ["zh-CN", "演示版"],
    ["ko", "데모 에디션"],
  ]) {
    const r = await request.get("/?lang=" + locale, {
      headers: { "Accept-Language": "fr", Cookie: "luster_locale=ko" },
    })
    const html = await r.text()
    expect(html).toContain('<html lang="' + locale + '"')
    expect(html).toContain('data-currency="' + (locale === "ja" ? "JPY" : "USD") + '"')
    expect(html).toContain('<h1 id="machine-title"><span data-copy="Demo Edition">' + title)
    expect(html).toContain('hrefLang="x-default"')
    expect(r.headers()["cache-control"]).toContain("private")
  }
})

displayTest(
  "first visits use the browser language for ticket and prize prices",
  async ({ browser, displayURL }) => {
    for (const [language, locale, currency, ticket, owl] of [
      ["en-JP", "en", "USD", "$2.75", "$1.65"],
      ["ja-US", "ja", "JPY", "￥500", "￥300"],
      ["zh-CN", "zh-CN", "USD", "US$2.75", "US$1.65"],
      ["ko-KR", "ko", "USD", "US$2.75", "US$1.65"],
    ]) {
      const context = await browser.newContext({ locale: language })
      try {
        const page = await context.newPage()
        await page.goto(displayURL)
        await expect(page.locator("html")).toHaveAttribute("lang", locale)
        await expect(page.locator(".pref-trigger")).toContainText(currency)
        await expect(page.locator("#ticket-price")).toHaveText(ticket)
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
  "the picker changes the active page and keeps independent preferences on a new visit",
  async ({ browser, displayURL }) => {
    const context = await browser.newContext({
      baseURL: displayURL,
      locale: "ko-KR",
      extraHTTPHeaders: { "CF-IPCountry": "US" },
      viewport: { width: 390, height: 844 },
    })
    const page = await context.newPage()
    await page.goto("/")
    const html = page.locator("html"),
      pill = page.locator(".pref-trigger")
    await expect(html).toHaveAttribute("lang", "ko")
    await expect(html).toHaveAttribute("data-currency", "USD")
    await expect(page.locator("#ticket-price")).toHaveText("US$2.75")
    await openPreferences(page)
    const options = page.locator("#pref-panel")
    await expect(options.locator("[lang=ko]")).toBeFocused()
    await page.keyboard.press("ArrowUp")
    await page.keyboard.press("Enter")
    await expect(page.locator("h1")).toHaveText("演示版")
    await expect(options).toBeVisible()
    await options.locator("[lang=ja]").click()
    await expect(html).toHaveAttribute("data-currency", "JPY")
    await expect(page.locator("#ticket-price")).toHaveText(/^[¥￥]500$/)
    expect((await context.cookies()).some((cookie) => cookie.name === "luster_currency")).toBe(
      false,
    )
    await page.reload()
    await expect(pill).toContainText("JPY")
    await openPreferences(page)
    await options.getByRole("button", { name: "JPY", exact: true }).click()
    await options.locator("[lang=zh-CN]").click()
    await expect(pill).toContainText("JPY")
    await page.keyboard.press("Escape")
    await expect(pill).toBeFocused()
    const cookies = await context.cookies()
    expect(cookies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "luster_locale", value: "zh-CN" }),
        expect.objectContaining({ name: "luster_currency", value: "JPY" }),
      ]),
    )
    await page.close()
    const revisit = await context.newPage()
    await revisit.goto("/profile")
    await expect(revisit.locator("h1")).toHaveText("个人主页")
    await expect(revisit.locator("html")).toHaveAttribute("data-currency", "JPY")
    await context.close()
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
  await page.addInitScript(
    ({ address, at }) => {
      localStorage.setItem(
        "luster-v3:test:" + address,
        JSON.stringify({ draws: [{ serial: 62, at }] }),
      )
    },
    { address: wallet.publicKey.toBase58(), at },
  )
  await page.goto("/profile?lang=ja&signer=injected")
  await page.locator(".account button").click()
  await page.locator("label:has(input[value=pulls])").click()
  const timestamp = page.locator("#p-pulls time")
  const label = (locale: string) =>
    page.evaluate(
      ({ locale, at }) =>
        new Date(at).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" }),
      { locale, at },
    )
  await expect(timestamp).toHaveText(await label("ja"))
  await openPreferences(page)
  await page.locator('#pref-panel [lang="en"]').click()
  await expect(timestamp).toHaveText(await label("en"))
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

displayTest(
  "reopening the token ticket updates its currency and language without changing its quote",
  async ({ page, displayURL }) => {
    const rpc = clusters.devnet.rpc
    const inventory = await program(new Connection(rpc)).coder.accounts.encode("inventory", {
      available: 0x7f,
    })
    await page.route(rpc + "/**", async (route) => {
      const { id, params } = route.request().postDataJSON()
      const value =
        params[0] === paidInventoryAddress.toBase58()
          ? {
              data: [inventory.toString("base64"), "base64"],
              owner: programId.toBase58(),
              lamports: 1,
              executable: false,
              rentEpoch: 0,
            }
          : null
      await route.fulfill({ json: { jsonrpc: "2.0", id, result: { context: { slot: 1 }, value } } })
    })
    await page.route("**/api/pay/quote", async (route) => {
      await route.fulfill({
        json: await quote({ COINGECKO_PLAN: "mock" }, route.request().postDataJSON()),
      })
    })
    await page.goto(displayURL + "/pay?lang=en&signer=injected")
    const dialog = page.locator("dialog[open]")
    await dialog.locator("input[value=usdc]").check({ force: true })
    await expect(dialog.locator(".pay-amount")).toContainText("USDC")
    await expect(dialog.locator(".stock")).toHaveText("Paid stock 7 of 32")
    const amount = await dialog.locator(".pay-amount").innerText()
    await page.keyboard.press("Escape")
    await openPreferences(page)
    const picker = page.locator("#pref-panel")
    await picker.locator("[lang=ja]").click()
    const euro = picker.getByRole("button", { name: "EUR", exact: true })
    await expect(euro).toBeEnabled()
    await euro.click()
    await page.keyboard.press("Escape")
    await expect(page.locator("#m-action button")).toHaveText("€2.50をトークンで支払う")
    await page.locator("#m-action button").click()
    await expect(dialog.locator(".stock")).toHaveText("有料抽選は残り7回（全32回）")
    const price = "€2.50"
    await expect(dialog.locator("h2")).toContainText(price)
    await expect(dialog.locator(".quote-label")).toHaveText(`チケット1枚（${price}）の支払額`)
    await expect(dialog.locator("input[value=usdc]")).toBeChecked()
    await expect(dialog.locator(".pay-amount")).toHaveText(amount)
  },
)

displayTest.describe("ECB outage", () => {
  displayTest.use({ fxAvailable: false })
  displayTest(
    "shows the original yen price and disables unsupported currencies",
    async ({ page, displayURL }) => {
      await page.context().addCookies([{ name: "luster_currency", value: "EUR", url: displayURL }])
      await page.goto(displayURL + "/?lang=en")
      await expect(page.locator("#ticket-price")).toHaveText("¥500")
      await expect(page.getByRole("button", { name: "Sign in to draw" })).toBeEnabled()
      await openPreferences(page)
      const picker = page.locator("#pref-panel")
      await expect(picker.getByRole("button", { name: "JPY", exact: true })).toBeEnabled()
      for (const code of ["USD", "CNY", "EUR", "KRW"])
        await expect(picker.getByRole("button", { name: code, exact: true })).toBeDisabled()
      await expect(picker).toContainText("Exchange rates unavailable.")
    },
  )
})

test("retired links retain the explicit language and signer when opening their sheets", async ({
  page,
}) => {
  for (const [path, search, lang, body] of [
    ["/pay?lang=ja&signer=injected", "?pay=1&lang=ja&signer=injected", "ja", "トークンで"],
    ["/coins/01?lang=ko", "?lang=ko", "ko", "뽑기 참고가"],
  ]) {
    await page.goto(path)
    expect(new URL(page.url()).search).toBe(search)
    await expect(page.locator("html")).toHaveAttribute("lang", lang)
    await expect(
      page.locator(path.startsWith("/coins/") ? "#coin-page" : "dialog[open]"),
    ).toContainText(body)
  }
})

displayTest(
  "fiat range text clears the odds bars on narrow screens",
  async ({ page, displayURL }) => {
    await page.goto(displayURL + "/?lang=zh-CN")
    await page.locator(".account button").waitFor()
    await page.locator(".odds summary").click()
    for (const width of [360, 390]) {
      await page.setViewportSize({ width, height: 844 })
      for (const currency of ["USD", "JPY", "EUR", "CNY", "KRW"]) {
        await openPreferences(page)
        await page
          .locator("#pref-panel")
          .getByRole("button", { name: currency, exact: true })
          .click()
        await page.keyboard.press("Escape")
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
        await page.locator("#menu-toggle").click()
        const nav = page.locator(".bar nav")
        await expect(nav).toBeVisible()
        for (const link of await nav.getByRole("link").all()) {
          const box = await link.boundingBox()
          expect(box!.width).toBeGreaterThanOrEqual(width - 20)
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

test("the coin sheet keeps both mobile gutters in every language", async ({ page }) => {
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 844 })
    for (const locale of ["en", "ja", "zh-CN", "ko"]) {
      await page.goto("/?coin=62&lang=" + locale)
      await expect(page.locator(".chart-foot")).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      const geometry = await page.locator(".coin-info").evaluate((info) => {
        // Classic scrollbars occupy part of the sheet on Linux. Measure its usable content area.
        const sheet = info.closest("dialog")!
        const contentLeft = sheet.getBoundingClientRect().left + sheet.clientLeft
        const contentRight = contentLeft + sheet.clientWidth
        const { left, right } = info.querySelector(".coin-top")!.getBoundingClientRect()
        const actual = info.querySelector("h2")!
        return {
          left: left - contentLeft,
          right: contentRight - right,
          fullTitle: actual.scrollWidth <= actual.clientWidth,
          lastChipRight:
            contentRight -
            document.querySelector(".chips button:last-child")!.getBoundingClientRect().right,
          chartFits: info.scrollWidth <= info.clientWidth,
        }
      })
      expect(geometry).toEqual({
        left: 16,
        right: 16,
        fullTitle: true,
        lastChipRight: 16,
        chartFits: true,
      })
      const dialog = page.locator("dialog[open]")
      const titleClearsClose = await dialog.evaluate((sheet) => {
        sheet.scrollTop = 314
        const close = sheet.querySelector(".sheet-close")!.getBoundingClientRect()
        const range = document.createRange()
        range.selectNodeContents(sheet.querySelector("h2")!)
        return [...range.getClientRects()].every(
          (line) =>
            line.right + 4 <= close.left ||
            line.top >= close.bottom + 4 ||
            line.bottom + 4 <= close.top,
        )
      })
      expect(titleClearsClose).toBe(true)
      await dialog.locator(".chips button:last-child").click()
      await expect(dialog.locator("h2")).toContainText("#70")
      await dialog.locator(".sheet-close").click()
      await expect(dialog).toHaveCount(0)
    }
  }
})

displayTest.describe("inventory before the first successful index run", () => {
  displayTest.use({ emptyIndex: true })
  displayTest(
    "a failed scheduled read reports an exception and leaves the index uninitialized",
    async ({ request, displayTarget }) => {
      const result = await displayTarget.harness!.getWorker().scheduled({ cron: "* * * * *" })
      expect(result.outcome).toBe("exception")
      const inventory = await request.get(displayTarget.url + "/api/v3/inventory?limit=1")
      expect((await inventory.json()).index).toMatchObject({
        lastError: expect.stringContaining("RPC HTTP 503 from offline.quiknode.pro"),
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
      expect((await response.json()).index).toMatchObject({
        lastError: expect.stringContaining("RPC HTTP 503 from offline.quiknode.pro"),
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
            await expect(page.locator(".chip-status")).toHaveText("保有者を確認できません")
            await expect(page.locator(".coin-actions")).toBeHidden()
            const gap = await page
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

test("coin 79's recorded mint to the pool reads as one localized event", async ({ page }) => {
  const pool = "EUr22n9XtnfKPqJoZCQNj4W1fLQ3TEY5QHpWQ3t9svsr"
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
            signature:
              "61pbatrStEuuvaxo6G7fnUtz1Krt5pYDLGFyoAGxFjYHk1eK1ueSXUrMgEyNFgN3DQAFLAn9WWBWtGcZFmpZEgAQ",
          },
        ],
      },
    }),
  )
  for (const [locale, label] of [
    ["en", "Minted to the pool"],
    ["ja", "賞品プールに発行"],
    ["zh-CN", "已铸造到奖池"],
    ["ko", "경품 풀에 발행"],
  ]) {
    await page.goto("/?coin=79&lang=" + locale)
    await expect(page.locator(".coin-actions button")).toBeEnabled()
    await page.getByRole("tab").nth(2).click()
    await expect(page.locator(".coin-panel li b")).toHaveText(label)
  }
})
