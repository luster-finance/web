import { expect, type Page } from "@playwright/test"
import { Keypair } from "@solana/web3.js"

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
  await page.goto(displayURL + "/trade-demo" + dirty)
  await list(page)
  await expect(page.locator(".demo-facts")).toContainText("Asking price")
  await page.reload()
  await expect(page.getByRole("button", { name: "Switch to buyer" })).toBeVisible()
  expect([...cap.names, ...cap.tags, ...cap.unexpected]).toEqual([])
  await expect(page.locator('iframe[title="Analytics"]')).toHaveCount(0)
})
for (const real of [false, true]) {
  test(`${real ? "real offline tag" : "isolated tag"} captures demo actions and fixed pages without a consent step`, async ({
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
        return [canReadParent, document.referrer, document.cookie.includes("luster_")]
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

test("every page view measures from the first visit, once per screen, with no consent UI", async ({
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
  await expect.poll(() => cap.names.filter((n) => n === "page_view").length).toBe(1)
  await expect(page.locator("#analytics-preferences")).toHaveCount(0)
  await expect(page.locator("footer")).not.toContainText("Analytics")
  if (await page.locator("#menu-toggle").isVisible()) await page.locator("#menu-toggle").click()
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
  // A reload is a new page view, and the completed listing is not sent again.
  await page.reload()
  await expect(page.getByRole("button", { name: "Switch to buyer" })).toBeVisible()
  await expect.poll(() => cap.names.filter((n) => n === "page_view").length).toBe(6)
  expect(cap.operations).toEqual(listing)
  expect(cap.names.filter((n) => n === "coin_detail_open")).toHaveLength(1)
  const cookies = await page.context().cookies(displayURL)
  expect(cookies.map((c) => c.name)).not.toContain("luster_analytics")
  expect(
    await page.evaluate(() =>
      Object.keys(localStorage).filter((key) => key.startsWith("luster:analytics:revoked")),
    ),
  ).toEqual([])
  expect([...cap.leaks, ...cap.unexpected, ...errors]).toEqual([])
})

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
  await expect(page.locator(".account-trigger")).toBeVisible()
  await expect.poll(() => cap.names.filter((n) => n === "login").length).toBe(1)
  await page.reload()
  await expect(page.locator(".account button")).toBeVisible()
  await expect.poll(() => cap.names.filter((n) => n === "page_view").length).toBe(2)
  expect(cap.names.filter((n) => n === "login_start")).toHaveLength(1)
  expect(cap.names.filter((n) => n === "login")).toHaveLength(1)
  expect([...cap.leaks, ...cap.unexpected]).toEqual([])
})

test("an invalid ID loads no tag", async ({ page, displayURL }) => {
  const cap = await capture(page, new URL(displayURL).origin, "G-SECRET?bad")
  await page.goto(displayURL + "/profile?lang=en")
  await page.locator(".account button").waitFor()
  await expect(page.locator('iframe[title="Analytics"]')).toHaveCount(0)
  expect([...cap.names, ...cap.tags, ...cap.unexpected]).toEqual([])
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
  const toast = dialog.locator(".operation-toast")
  await expect(toast.getByRole("alert")).toHaveText("Couldn’t get a quote.")
  await expect(dialog.locator(".quote [role=alert]")).toHaveCount(0)
  unavailable = false
  await toast.getByRole("button", { name: "Retry", exact: true }).click()
  await expect(dialog.locator(".pay-amount")).toContainText("USDC")
  expect(errors.filter((e) => !e.includes("503"))).toEqual([])
})

test("the demo still saves a listing when the frame cannot load", async ({ page, displayURL }) => {
  const cap = await capture(page, new URL(displayURL).origin, fakeId)
  await page.route(frameOrigin + "/analytics/frame", (route) => route.abort())
  await page.goto(displayURL + "/trade-demo?lang=en")
  await list(page)
  await expect(page.locator(".demo-facts")).toContainText("Asking price")
  expect([...cap.tags, ...cap.names]).toEqual([])
})
