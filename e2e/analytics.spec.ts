import { readFileSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"

import { expect, type Page } from "@playwright/test"
import { Keypair } from "@solana/web3.js"

import { message } from "../src/i18n/messages"
import { locales } from "../src/i18n/preferences"
import { displayTest as test } from "./display-worker"
import { injectWallet } from "./wallet"

test.use({ tradeDemo: true })
const fakeId = "G-ABCDEFGHIJ"
const markers = [
  "private@example.invalid",
  "walletFixtureSecret",
  "signatureFixtureSecret",
  "campaignFixtureSecret",
  "referrerFixtureSecret",
  "titleFixtureSecret",
]
const dirty =
  "?lang=en&email=private%40example.invalid&wallet=walletFixtureSecret&utm_source=campaignFixtureSecret#signatureFixtureSecret"

// Stand-in for the vendor only. All commands come from the built application's frame bootstrap.
const stub = `const receive = args => {
 if(args[0] === "event") fetch("https://www.google-analytics.com/g/collect?en="+args[1], {
 method:"POST", body:JSON.stringify(args[2]), mode:"no-cors"
 })
};
window.dataLayer.forEach(receive);
window.dataLayer.push = (...entries) => {entries.forEach(receive); return 0};`

async function capture(page: Page, origin: string, id: string | null, real = false) {
  const names: string[] = [],
    operations: string[] = [],
    tags: string[] = [],
    leaks: string[] = [],
    unexpected: string[] = []
  await page.route("**/*", async (route) => {
    const request = route.request(),
      url = new URL(request.url())
    if (url.origin === origin) {
      if (
        id !== null &&
        request.isNavigationRequest() &&
        ["/", "/profile", "/trade-demo"].includes(url.pathname)
      ) {
        const res = await route.fetch()
        const html = await res.text()
        const blank = '<meta name="luster-ga4" content=""/>'
        expect(html).toContain(blank)
        await route.fulfill({
          response: res,
          body: html.replace(blank, blank.replace('content=""', 'content="' + id + '"')),
        })
      } else await route.continue()
      return
    }
    const headers = await request.allHeaders()
    const body = request.postData() ?? ""
    const wire = [url.href, JSON.stringify(headers), body]
      .map((v) => {
        try {
          return decodeURIComponent(v)
        } catch {
          return v
        }
      })
      .join(" ")
    leaks.push(...markers.filter((m) => wire.includes(m)))
    if (url.hostname === "www.googletagmanager.com" && url.pathname === "/gtag/js") {
      tags.push(url.searchParams.get("id") ?? "")
      if (headers.referer) leaks.push("tag referer")
      await route.fulfill({
        headers: { "Access-Control-Allow-Origin": "*" },
        contentType: "application/javascript",
        body: real ? readFileSync(process.env.GA4_TAG_FILE!, "utf8") : stub,
      })
    } else if (
      ["www.google-analytics.com", "region1.google-analytics.com"].includes(url.hostname) &&
      url.pathname === "/g/collect"
    ) {
      if (headers.referer) leaks.push("collect referer")
      if (real) {
        for (const line of body.split("\n")) {
          const params = new URLSearchParams(url.search.slice(1) + "&" + line)
          const name = params.get("en")
          if (name) names.push(name)
          if (
            params.get("dl") &&
            ![
              "https://testnet.luster.finance/",
              "https://testnet.luster.finance/profile",
              "https://testnet.luster.finance/trade-demo",
            ].includes(params.get("dl")!)
          )
            leaks.push("unexpected page location")
        }
      } else {
        names.push(url.searchParams.get("en")!)
        const data = JSON.parse(body)
        if (data.operation)
          operations.push([names.at(-1), data.operation, data.transaction_mode].join("/"))
      }
      await route.fulfill({ status: 204 })
    } else {
      unexpected.push(url.origin)
      await route.abort()
    }
  })
  return { names, operations, tags, leaks, unexpected }
}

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
  }) => {
    test.skip(
      real && !process.env.GA4_TAG_FILE,
      "Supply a local copy of gtag.js for the synthetic measurement ID",
    )
    const cap = await capture(page, new URL(displayURL).origin, fakeId, real)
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
    expect(cap.names.filter((n) => n === "operation_start")).toHaveLength(3)
    expect(cap.names.filter((n) => n === "page_view")).toHaveLength(1)
    expect(cap.names).not.toContain("operation_cancel")
    if (!real)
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
    expect(cap.tags).toEqual([fakeId, fakeId])
    expect([...cap.leaks, ...cap.unexpected]).toEqual([])
  })
}

test("guest grants and withdraws from Settings; later navigation sends nothing", async ({
  page,
  displayURL,
}) => {
  const cap = await capture(page, new URL(displayURL).origin, fakeId, !!process.env.GA4_TAG_FILE)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text())
  })
  await page.goto(displayURL + "/profile" + dirty)
  await page.locator(".account button").waitFor()
  const footer = page.locator("#analytics-preferences")
  await footer.click()
  await expect(page.getByRole("button", { name: "Off", exact: true })).toBeFocused()
  expect(cap.tags).toEqual([])
  await page.getByRole("button", { name: "On", exact: true }).click()
  await expect(
    page.locator("[aria-live=polite]").filter({ hasText: "Analytics on." }),
  ).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(footer).toBeFocused()
  await expect.poll(() => cap.names.includes("page_view")).toBe(true)
  await page.getByRole("navigation").getByRole("link", { name: "Market", exact: true }).click()
  await expect(page.locator("#machine-title")).toBeVisible()
  await expect(page.getByRole("button", { name: "Sign in to draw" })).toBeVisible()
  await page.locator(".prize[data-design=owl]").click()
  await expect(page.locator("dialog.sheet.wide")).toBeVisible()
  await expect.poll(() => cap.names.includes("coin_detail_open")).toBe(true)
  await page.getByRole("button", { name: "Close", exact: true }).click()
  await footer.click()
  await expect(page.getByRole("button", { name: "On", exact: true })).toBeFocused()
  await page.getByRole("button", { name: "Off", exact: true }).click()
  await expect(page.locator('iframe[title="Analytics"]')).toHaveCount(0)
  const previous = { names: [...cap.names], tags: [...cap.tags] }
  await page.keyboard.press("Escape")
  await page.getByRole("link", { name: "Try a demo trade" }).click()
  await list(page)
  await page.reload()
  await expect(page.getByRole("button", { name: "Switch to buyer" })).toBeVisible()
  expect({ names: cap.names, tags: cap.tags }).toEqual(previous)
  expect(cap.names.filter((n) => n === "page_view")).toHaveLength(2)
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
