import { mkdir } from "node:fs/promises"
import { join } from "node:path"

import { expect, type Page } from "@playwright/test"
import { Keypair } from "@solana/web3.js"

import { message } from "../src/i18n/messages"
import { locales } from "../src/i18n/preferences"
import { quote } from "../worker/quote"
import {
  blockedTagDiagnostic,
  capture,
  fakeId,
  frameOrigin,
  offlineTagId,
} from "./analytics-capture"
import { displayTest as test } from "./display-worker"
import { injectWallet } from "./wallet"

test.use({ serviceWorkers: "block" })
const dirty =
  "?lang=en&email=private%40example.invalid&wallet=walletFixtureSecret&utm_source=campaignFixtureSecret#signatureFixtureSecret"

async function list(page: Page) {
  await page.getByRole("button", { name: "List for sale" }).click()
  await page.getByRole("button", { name: "Confirm listing" }).click()
}
test("empty ID makes no tag or collect request after a saved demo listing", async ({
  page,
  displayURL,
}) => {
  const cap = await capture(page, new URL(displayURL).origin, null)
  await page.context().addCookies([{ name: "luster_analytics", value: "granted", url: displayURL }])
  await page.goto(displayURL + "/trade-demo" + dirty)
  await list(page)
  await expect(page.locator(".demo-facts")).toContainText("Asking price")
  await page.reload()
  await expect(page.getByRole("button", { name: "Switch to buyer" })).toBeVisible()
  expect([...cap.names, ...cap.tags, ...cap.unexpected]).toEqual([])
  await expect(page.locator('iframe[title="Analytics"]')).toHaveCount(0)
})
for (const real of [false, true]) {
  test(`${real ? "real offline tag" : "isolated tag"} captures only consented demo actions and fixed pages`, async ({
    page,
    displayURL,
    browserName,
  }) => {
    test.skip(
      real && !process.env.GA4_TAG_FILE,
      "Supply a local copy of gtag.js for the matching measurement ID",
    )
    if (real && browserName === "chromium") {
      const cdp = await page.context().newCDPSession(page)
      await cdp.send("Network.setCookieControls", { enableThirdPartyCookieRestriction: true })
    }
    const id = real ? offlineTagId : fakeId
    const cap = await capture(page, new URL(displayURL).origin, id, real)
    await page
      .context()
      .addCookies([{ name: "luster_analytics", value: "granted", url: displayURL }])
    await page.goto(displayURL + "/trade-demo" + dirty, {
      referer: "https://example.invalid/referrerFixtureSecret",
    })
    await page.evaluate(() => {
      document.title = "titleFixtureSecret"
      history.replaceState(null, "", "?utm_source=campaignFixtureSecret#signatureFixtureSecret")
    })
    await page.getByRole("button", { name: "List for sale" }).click()
    await page.getByRole("button", { name: "Close" }).click()
    await list(page)
    await page.getByRole("button", { name: "Switch to buyer" }).click()
    await page.getByRole("button", { name: "Buy now" }).click()
    await page.getByRole("button", { name: "Confirm purchase" }).click()
    await expect(page.locator(".demo-history li")).toHaveCount(3)
    await expect
      .poll(() => cap.names.filter((n) => n === "operation_complete").length, { timeout: 20000 })
      .toBe(2)
    const frame = page.frames().find((f) => f.url() === frameOrigin + "/analytics/frame")!
    expect(
      await frame.evaluate(() => {
        let canReadParent = false
        try {
          canReadParent = Boolean(parent.document)
        } catch {
          /* Cross-origin. */
        }
        return [canReadParent, document.referrer, document.cookie.includes("luster_analytics")]
      }),
    ).toEqual([false, "", false])
    const cookies = (await page.context().cookies(frameOrigin)).filter((c) =>
      c.name.startsWith("_ga"),
    )
    expect(cookies.map((c) => c.name)).toContain(real ? "_ga" : "_ga_probe")
    for (const cookie of cookies) {
      expect(cookie.domain).toBe(new URL(frameOrigin).hostname)
      expect(cookie.secure).toBe(true)
      expect(cookie.sameSite).toBe("None")
      expect(cookie.expires).toBe(-1)
      if (browserName === "chromium") expect(cookie.partitionKey).toBeTruthy()
    }
    expect(cap.names.filter((n) => n === "operation_start")).toHaveLength(3)
    expect(cap.names.filter((n) => n === "page_view")).toHaveLength(1)
    expect(cap.names).not.toContain("operation_cancel")
    expect(cap.operations).toEqual([
      "operation_start/list/demo",
      "operation_start/list/demo",
      "operation_complete/list/demo",
      "operation_start/buy/demo",
      "operation_complete/buy/demo",
    ])
    await page.reload()
    await expect(page.locator(".demo-history li")).toHaveCount(3)
    await expect.poll(() => cap.names.filter((n) => n === "page_view").length).toBe(2)
    expect(cap.names.filter((n) => n === "operation_complete")).toHaveLength(2)
    expect(cap.tags).toEqual([id, id])
    expect([...cap.leaks, ...cap.unexpected]).toEqual([])
  })
}

test("guest grants and withdraws from Settings; later navigation sends nothing", async ({
  page,
  displayURL,
}) => {
  const cap = await capture(
    page,
    new URL(displayURL).origin,
    offlineTagId,
    !!process.env.GA4_TAG_FILE,
  )
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  page.on("console", (m) => {
    if (m.type() === "error" && !blockedTagDiagnostic(m.text())) errors.push(m.text())
  })
  await page.goto(displayURL + "/profile" + dirty)
  await page.locator(".account button").waitFor()
  const footer = page.locator("#analytics-preferences")
  await footer.click()
  await expect(page.getByRole("button", { name: "Off", exact: true })).toBeFocused()
  expect([cap.tags.length, cap.collectRequests]).toEqual([0, 0])
  await page.getByRole("button", { name: "On", exact: true }).click()
  await expect(
    page.locator("[aria-live=polite]").filter({ hasText: "Analytics on." }),
  ).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(footer).toBeFocused()
  await expect.poll(() => cap.names.includes("page_view")).toBe(true)
  await page.getByRole("navigation").getByRole("link", { name: "Market", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Market" })).toBeVisible()
  await expect.poll(() => cap.names.filter((n) => n === "page_view").length).toBe(2)
  await page.locator('.prize[data-serial="10"]').click()
  await expect(page.locator("#coin-page .coin-info")).toBeVisible()
  await expect.poll(() => cap.names.includes("coin_detail_open")).toBe(true)
  await expect.poll(() => cap.names.filter((n) => n === "page_view").length).toBe(3)
  await page.locator(".back-link").click()
  await expect.poll(() => cap.names.filter((n) => n === "page_view").length).toBe(4)
  await page.getByRole("link", { name: "Try a demo trade" }).click()
  await list(page)
  const listing = ["operation_start/list/demo", "operation_complete/list/demo"]
  await expect.poll(() => [...cap.operations]).toEqual(listing)
  expect(cap.names.filter((n) => n === "page_view")).toHaveLength(5)
  await page.reload()
  await expect(page.getByRole("button", { name: "Switch to buyer" })).toBeVisible()
  await expect.poll(() => cap.names.filter((n) => n === "page_view").length).toBe(6)
  expect(cap.operations).toEqual(listing)
  await page.goto(displayURL + "/profile" + dirty)
  await expect.poll(() => cap.names.filter((n) => n === "page_view").length).toBe(7)
  await footer.click()
  await expect(page.getByRole("button", { name: "On", exact: true })).toBeFocused()
  await page.getByRole("button", { name: "Off", exact: true }).click()
  await expect(page.locator('iframe[title="Analytics"]')).toHaveCount(0)
  const previous = [cap.tags.length, cap.collectRequests]
  await page.keyboard.press("Escape")
  await page.goto(displayURL + "/trade-demo" + dirty)
  await page.getByRole("button", { name: "Switch to buyer" }).click()
  await page.getByRole("button", { name: "Buy now" }).click()
  await page.getByRole("button", { name: "Confirm purchase" }).click()
  await page.reload()
  await expect(page.locator(".demo-history li")).toHaveCount(3)
  expect([cap.tags.length, cap.collectRequests]).toEqual(previous)
  expect(cap.operations).toEqual(listing)
  expect([...cap.leaks, ...cap.unexpected, ...errors]).toEqual([])
})

for (const width of [1440, 390, 360]) {
  test(`localized opt-in, footer focus and cookie persistence at ${width}px`, async ({
    page,
    displayURL,
  }) => {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : width === 390 ? 844 : 640 })
    const cap = await capture(page, new URL(displayURL).origin, null)
    const errors: string[] = []
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text())
    })
    page.on("pageerror", (e) => errors.push(e.message))
    for (const locale of locales) {
      const t = (key: string) => message(key, locale)
      await page.goto(displayURL + "/profile?lang=" + locale)
      await page.locator(".account button").first().waitFor()
      const footer = page.locator("#analytics-preferences")
      await expect(footer).toHaveText(t("Analytics: Off"))
      await footer.click()
      const off = page.getByRole("button", { name: t("Off"), exact: true }),
        on = page.getByRole("button", { name: t("On"), exact: true })
      await expect(off).toBeFocused()
      await expect(off).toBeInViewport()
      await expect(off).toHaveCSS("background-color", "rgb(22, 20, 15)")
      if (width === 390 && locale === "en" && process.env.ANALYTICS_SHOTS) {
        await mkdir(process.env.ANALYTICS_SHOTS, { recursive: true })
        await page.screenshot({ path: join(process.env.ANALYTICS_SHOTS, "off-entry-390.png") })
      }
      await page.keyboard.press("Tab")
      await expect(on).toBeFocused()
      await page.keyboard.press("Space")
      await expect(on).toHaveAttribute("aria-pressed", "true")
      await expect(page.locator(".pref-analytics [aria-live]")).toHaveText(t("Analytics on."))
      if (process.env.ANALYTICS_SHOTS) {
        await mkdir(process.env.ANALYTICS_SHOTS, { recursive: true })
        await page.screenshot({
          path: join(process.env.ANALYTICS_SHOTS, `settings-${width}-${locale}.png`),
          animations: "disabled",
        })
      }
      await page.keyboard.press("Escape")
      await expect(footer).toBeFocused()
      await expect(footer).toHaveText(t("Analytics: On"))
      if (process.env.ANALYTICS_SHOTS)
        await page.screenshot({
          path: join(process.env.ANALYTICS_SHOTS, `footer-${width}-${locale}.png`),
          animations: "disabled",
        })
      await page.reload()
      await expect(footer).toHaveText(t("Analytics: On"))
      await footer.click()
      await expect(on).toBeFocused()
      await off.click()
      await expect(page.locator(".pref-analytics [aria-live]")).toHaveText(
        t("Analytics off. Nothing more is sent."),
      )
      await page.keyboard.press("Escape")
    }
    expect([...cap.tags, ...cap.names, ...cap.unexpected, ...errors]).toEqual([])
  })
}

test("wallet login emits the explicit start and confirmed connection once", async ({
  page,
  displayURL,
}) => {
  const who = Keypair.generate()
  await injectWallet(page, who, {
    beforeSign: () => {
      throw new Error("Signing is outside this test")
    },
  })
  await page.context().addCookies([{ name: "luster_analytics", value: "granted", url: displayURL }])
  const cap = await capture(page, new URL(displayURL).origin, fakeId)
  await page.route("https://api.devnet.solana.com/**", (r) =>
    r.fulfill({
      json: {
        jsonrpc: "2.0",
        id: r.request().postDataJSON()?.id,
        result: { context: { slot: 1 }, value: 0 },
      },
    }),
  )
  await page.goto(displayURL + "/profile?lang=en&signer=injected")
  await page.locator(".account button").click()
  await expect(page.locator(".account a")).toBeVisible()
  await expect.poll(() => cap.names.filter((n) => n === "login").length).toBe(1)
  await page.reload()
  await expect(page.locator(".account button")).toBeVisible()
  await expect.poll(() => cap.names.filter((n) => n === "page_view").length).toBe(2)
  expect(cap.names.filter((n) => n === "login_start")).toHaveLength(1)
  expect(cap.names.filter((n) => n === "login")).toHaveLength(1)
  expect([...cap.leaks, ...cap.unexpected]).toEqual([])
})

test("invalid ID, invalid choice and a blocked preference write stay off", async ({
  browser,
  displayURL,
}) => {
  for (const scenario of ["id", "invalid choice", "blocked cookie"] as const) {
    const page = await browser.newPage()
    try {
      const cap = await capture(
        page,
        new URL(displayURL).origin,
        scenario === "id" ? "G-SECRET?bad" : fakeId,
      )
      await page.context().addCookies([
        {
          name: "luster_analytics",
          value: scenario === "id" ? "granted" : "not-an-opt-in",
          url: displayURL,
        },
      ])
      if (scenario === "blocked cookie")
        await page.addInitScript(() =>
          Object.defineProperty(document, "cookie", { get: () => "", set: () => {} }),
        )
      await page.goto(displayURL + "/profile?lang=en")
      await page.locator(".account button").waitFor()
      await page.locator("#analytics-preferences").click()
      if (scenario === "blocked cookie") {
        await page.getByRole("button", { name: "On", exact: true }).click()
        await expect(page.locator(".pref-analytics [aria-live]")).toHaveText(
          "Could not save your choice. Analytics is off.",
        )
      }
      if (scenario !== "id")
        await expect(page.getByRole("button", { name: "Off", exact: true })).toHaveAttribute(
          "aria-pressed",
          "true",
        )
      await expect(page.locator('iframe[title="Analytics"]')).toHaveCount(0)
      expect([...cap.names, ...cap.tags, ...cap.unexpected]).toEqual([])
    } finally {
      await page.close()
    }
  }
})

test("selected currency and Analytics pills retain ink and white text under the pointer", async ({
  page,
  displayURL,
}) => {
  await page.goto(displayURL + "/profile?lang=en")
  await page.locator(".account button").waitFor()
  await page.getByRole("button", { name: "Settings", exact: true }).click()
  const settings = page.getByRole("group", { name: "Settings" })
  const ink = "rgb(22, 20, 15)",
    white = "rgb(255, 255, 255)"
  const jpy = settings.getByRole("button", { name: "JPY", exact: true })
  await jpy.click()
  await jpy.hover()
  const off = settings.getByRole("button", { name: "Off", exact: true }),
    on = settings.getByRole("button", { name: "On", exact: true })
  await expect.soft(jpy).toHaveCSS("background-color", ink, { timeout: 1000 })
  await expect.soft(jpy).toHaveCSS("color", white)
  await on.hover()
  await expect(on).toHaveCSS("background-color", "rgb(246, 244, 238)")
  for (const selected of [on, off]) {
    await selected.click()
    await selected.hover()
    await expect.soft(selected).toHaveCSS("color", white)
    await expect.soft(selected).toHaveCSS("background-color", ink, { timeout: 1000 })
  }
  if (process.env.ANALYTICS_SHOTS) {
    await mkdir(process.env.ANALYTICS_SHOTS, { recursive: true })
    await page.screenshot({ path: join(process.env.ANALYTICS_SHOTS, "off-hover.png") })
  }
})

test("withdrawing despite a blocked cookie write stops both tabs through reload", async ({
  page,
  displayURL,
}) => {
  const context = page.context()
  const other = await context.newPage()
  const pages = [page, other]
  const caps = await Promise.all(
    pages.map((p) =>
      capture(p, new URL(displayURL).origin, offlineTagId, !!process.env.GA4_TAG_FILE),
    ),
  )
  const frame = (p: Page) => p.locator('iframe[title="Analytics"]')
  const footer = (p: Page) => p.locator("#analytics-preferences")
  await other.goto(displayURL + "/?lang=en")
  await page.goto(displayURL + "/profile?lang=en")
  await page.locator(".account button").first().waitFor()
  await other.locator(".account button").first().waitFor()
  await footer(page).click()
  await page.getByRole("button", { name: "On", exact: true }).click()
  for (const cap of caps) await expect.poll(() => cap.names.includes("page_view")).toBe(true)
  await page.evaluate(() => {
    Object.defineProperty(document, "cookie", {
      get: () => Reflect.get(Document.prototype, "cookie", document),
      set: () => {},
    })
  })
  await page.getByRole("button", { name: "Off", exact: true }).click()
  for (const p of pages) await expect(frame(p)).toHaveCount(0, { timeout: 4000 })
  const previous = caps.map((cap) => ({ names: [...cap.names], tags: [...cap.tags] }))
  await other.locator('.prize[data-serial="10"]').click()
  await expect(other.locator("#coin-page .coin-info")).toBeVisible()
  for (const p of pages) {
    await p.reload()
    await p.locator(".account button").first().waitFor()
    await expect(footer(p)).toHaveText("Analytics: Off")
    await expect(frame(p)).toHaveCount(0)
  }
  expect(caps.map((cap) => ({ names: cap.names, tags: cap.tags }))).toEqual(previous)
  await footer(page).click()
  await page.getByRole("button", { name: "On", exact: true }).click()
  for (const [index, cap] of caps.entries())
    await expect.poll(() => cap.tags.length).toBe(previous[index].tags.length + 1)
  expect(caps.flatMap((cap) => [...cap.leaks, ...cap.unexpected])).toEqual([])
})

test("guest ticket shows a quote, a quote-only token and a retry after an unavailable quote", async ({
  page,
  displayURL,
}) => {
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text())
  })
  await page.route("https://api.devnet.solana.com/**", (route) =>
    route.fulfill({
      json: {
        jsonrpc: "2.0",
        id: route.request().postDataJSON()?.id,
        result: { context: { slot: 1 }, value: null },
      },
    }),
  )
  let unavailable = false
  await page.route("**/api/pay/quote", async (route) => {
    if (unavailable)
      return route.fulfill({ status: 503, json: { error: "Quote temporarily unavailable." } })
    return route.fulfill({
      json: await quote({ COINGECKO_PLAN: "mock" }, route.request().postDataJSON()),
    })
  })
  await page.goto(displayURL + "/?pay=1&lang=en")
  const dialog = page.getByRole("dialog")
  await expect(dialog.locator(".pay-amount")).toContainText("SOL")
  await dialog.locator("input[value=jup]").check({ force: true })
  await expect(dialog.locator(".pay-amount")).toContainText("JUP")
  expect(errors).toEqual([])
  unavailable = true
  const failure = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/pay/quote" && r.status() === 503,
  )
  await dialog.locator("input[value=usdc]").check({ force: true })
  await failure
  await expect(dialog.locator(".quote[role=alert]")).toContainText("Quote temporarily unavailable.")
  unavailable = false
  await dialog.getByRole("button", { name: "Quote again" }).click()
  await expect(dialog.locator(".pay-amount")).toContainText("USDC")
  expect(errors.filter((e) => !e.includes("503"))).toEqual([])
})

test("the demo still saves a listing when the frame cannot load", async ({ page, displayURL }) => {
  const cap = await capture(page, new URL(displayURL).origin, fakeId)
  await page.context().addCookies([{ name: "luster_analytics", value: "granted", url: displayURL }])
  await page.route(frameOrigin + "/analytics/frame", (route) => route.abort())
  await page.goto(displayURL + "/trade-demo?lang=en")
  await list(page)
  await expect(page.locator(".demo-facts")).toContainText("Asking price")
  expect([...cap.tags, ...cap.names]).toEqual([])
})

test("a failed grant while revocation storage is unreadable stays off after storage recovers", async ({
  page,
  displayURL,
}) => {
  const other = await page.context().newPage()
  const tabs = [page, other]
  await page.context().addCookies([{ name: "luster_analytics", value: "granted", url: displayURL }])
  await page.addInitScript(() => {
    if (sessionStorage.getItem("restore-test-storage")) return
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new DOMException("Test storage restriction", "SecurityError")
      },
    })
  })
  const caps = await Promise.all(tabs.map((p) => capture(p, new URL(displayURL).origin, fakeId)))
  for (const p of tabs) {
    await p.goto(displayURL + "/profile?lang=en")
    await p.locator(".account button").first().waitFor()
  }
  const footer = (p: Page) => p.locator("#analytics-preferences")
  await expect(footer(page)).toHaveText("Analytics: Off")
  await expect.poll(() => caps[1].names.filter((n) => n === "page_view").length).toBe(1)
  await footer(page).click()
  await page.getByRole("button", { name: "On", exact: true }).click()
  await expect(page.locator(".pref-analytics [aria-live]")).toHaveText(
    "Could not save your choice. Analytics is off.",
  )
  await expect(footer(other)).toHaveText("Analytics: Off")
  expect(
    (await page.context().cookies(displayURL)).find((c) => c.name === "luster_analytics")?.value,
  ).toBe("denied")
  if (process.env.ANALYTICS_SHOTS)
    await page.screenshot({ path: join(process.env.ANALYTICS_SHOTS, "grant-failure-notice.png") })
  const counts = caps.map((c) => [c.tags.length, c.names.length])
  await page.evaluate(() => sessionStorage.setItem("restore-test-storage", "1"))
  for (const p of tabs) {
    await p.reload()
    await p.locator(".account button").first().waitFor()
    await expect(footer(p)).toHaveText("Analytics: Off", { timeout: 4000 })
    await expect(p.locator('iframe[title="Analytics"]')).toHaveCount(0)
  }
  expect(caps.map((c) => [c.tags.length, c.names.length])).toEqual(counts)
  if (process.env.ANALYTICS_SHOTS) {
    await footer(page).scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(process.env.ANALYTICS_SHOTS, "grant-failure-reloaded.png") })
  }
  await footer(page).click()
  await page.getByRole("button", { name: "On", exact: true }).click()
  for (const [i, c] of caps.entries()) await expect.poll(() => c.tags.length).toBe(counts[i][0] + 1)
})
