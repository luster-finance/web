import { createServer, request as requestHTTP } from "node:http"
import { request as requestHTTPS } from "node:https"

import { expect, type Page } from "@playwright/test"
import { Keypair } from "@solana/web3.js"

import { clusters } from "../src/clusters"
import { assetAddress } from "../src/contracts/idl/sdk/gacha.mts"
import notFoundDisplay from "../src/edition/not-found-display.json" with { type: "json" }
import { drawPrice } from "../src/gacha/draw-price"
import { solAmount } from "../src/gacha/purchase-view"
import { message } from "../src/i18n/messages"
import { locales, type Locale, type Rates } from "../src/i18n/preferences"
import { metadata } from "../src/inventory/v3"
import { expectCoinOwnership } from "./coin-ownership"
import { installRecorder, record, type Recorder } from "./motion-recorder"
import { answer } from "./outside"
import { answerRent } from "./rent"
import { markDocument } from "./same-document"
import { savedPurchase, savePurchases } from "./saved-purchase"
import { openLanguageMenu } from "./site-menu"
import { test } from "./test"
import { injectWallet } from "./wallet"

const ORIGIN = "https://testnet.luster.finance"

test("signed-out Gacha keeps its pool available while the fee RPC asks it to wait", async ({
  page,
}) => {
  const start = Date.now() + 60_000
  await page.clock.install({ time: start - 60_000 })
  await page.clock.pauseAt(start)
  let rentReads = 0
  let intake: "stopped" | "open" = "stopped"
  await page.route("**/api/gacha/status", (route) => route.fulfill({ json: { state: intake } }))
  await page.route(clusters.devnet.rpc + "**", (route) => {
    const request = route.request()
    const fixture = answer(request.method(), new URL(request.url()), request.postData() ?? "")
    if (!fixture) return route.fallback()
    rentReads++
    return rentReads === 1 || rentReads === 3
      ? route.fulfill({
          status: 429,
          headers: {
            "access-control-allow-origin": "*",
            "access-control-expose-headers": "retry-after",
            ...(rentReads === 1 && { "retry-after": "45" }),
          },
        })
      : route.fulfill({ contentType: fixture.type, body: fixture.body })
  })

  await page.goto("/?lang=en")
  await expect(page.locator("html")).toHaveAttribute("data-session", "out")
  await expect(page.getByRole("heading", { name: "Prize pool" })).toBeVisible()
  await expect(page.locator("#m-left")).toHaveText("90/100")
  const action = page.locator("#m-action")
  const fee = action.locator(".network-cost dd")
  await expect(action.getByRole("button", { name: "Not open now" })).toBeVisible()
  expect(rentReads).toBe(1)
  expect(await page.evaluate(() => Date.now())).toBe(start)

  // A new intake label confirms the same update has finished before moving the clock again.
  async function watchAt(elapsed: number, shown: string, reads: number) {
    intake = intake === "stopped" ? "open" : "stopped"
    await page.clock.pauseAt(start + elapsed)
    await expect(
      action.getByRole("button", { name: intake === "open" ? "Draw now" : "Not open now" }),
    ).toBeVisible()
    expect(await page.evaluate(() => Date.now())).toBe(start + elapsed)
    await expect(fee, `fee after ${elapsed} ms`).toHaveText(shown, { timeout: 5_000 })
    expect(rentReads).toBe(reads)
  }

  await watchAt(44_999, "—", 1)
  await expect(action.getByRole("button", { name: "Draw now" })).toBeEnabled()
  await watchAt(50_000, "≈0.003 SOL", 2)
  await watchAt(109_999, "≈0.003 SOL", 2)
  await watchAt(115_000, "—", 3)
  await watchAt(144_999, "—", 3)
  await watchAt(150_000, "≈0.003 SOL", 4)
})

test("the site is Gacha, Market and Profile, and retired addresses redirect to them", async ({
  page,
  request,
}) => {
  const moved = {
    "/draw": "/",
    "/coins": "/",
    "/activity": "/",
    "/shop": "/",
    "/shop/owl?series=v1": "/",
    "/demo": "/",
    "/pay": "/market",
    "/portfolio": "/profile",
    "/coins/7": "/coins/07",
    "/draw?signer=injected": "/?signer=injected",
  }
  for (const [from, to] of Object.entries(moved)) {
    const response = await request.get(from, { maxRedirects: 0 })
    expect(response.status(), from).toBe(301)
    expect(response.headers().location, from).toBe(to)
  }
  const sitemap = await (await request.get("/sitemap.xml")).text()
  expect(sitemap.match(/<loc>[^<]+<\/loc>/g)).toEqual([
    ...["/", "/market", "/profile"].flatMap((path) =>
      ["en", "ja", "zh-CN", "ko"].map((lang) => `<loc>${ORIGIN}${path}?lang=${lang}</loc>`),
    ),
  ])
  await page.goto("/")
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link")).toHaveText([
    "Gacha",
    "Market",
    "Profile",
  ])
  await page.goto("/missing")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(notFoundDisplay.heading)
})

test("route frames distinguish the reserved scrollbar gutter from horizontal movement", async ({
  page,
}) => {
  await page.addInitScript(installRecorder)
  await page.goto("/profile?lang=en")
  await expect(page.getByRole("heading", { level: 1, name: "Profile" })).toBeVisible()
  const sample = async (dx: number) => {
    await page.locator("#app").evaluate((app, x) => {
      app.style.translate = x + "px"
    }, dx)
    const { frames } = await record(
      page,
      () => page.waitForFunction(() => (window as unknown as Recorder).motion.frames.length >= 3),
      0,
    )
    for (const frame of frames) expect(Math.abs(frame.mainOffsetX - dx)).toBeLessThanOrEqual(1)
  }
  await sample(0)
  await sample(8)
})

test("public metadata, images and uncached draw responses share one origin", async ({
  request,
}) => {
  const metadata = await request.get("/inventory/v3/01.json")
  expect(metadata.ok()).toBe(true)
  expect(await metadata.json()).toMatchObject({
    name: "Theron Owl #01",
    external_url: ORIGIN + "/coins/01",
  })
  const image = await request.get("/inventory/v3/images/owl.webp")
  expect(image.headers()["content-type"]).toContain("image/webp")
  const drawStatus = await request.get("/api/gacha/status")
  expect(await drawStatus.json()).toEqual({ state: "unavailable" })
  expect(drawStatus.headers()["cache-control"]).toBe("no-store")
  const bad = await request.post("/api/gacha/quote", { data: "{" })
  expect(bad.status()).toBe(400)
  expect(await bad.json()).toMatchObject({ code: "bad_request" })
  const drawQuote = await request.post("/api/gacha/quote", {
    data: { buyer: "11111111111111111111111111111112", requestId: "0".repeat(16) },
  })
  expect(drawQuote.status()).toBe(503)
  expect(await drawQuote.json()).toEqual({ state: "unavailable" })
  const postedPage = await request.post("/missing")
  expect(postedPage.status()).toBe(405)
  expect(await postedPage.text()).toBe("")
  const trailingPage = await request.get("/profile/", { maxRedirects: 0 })
  expect(trailingPage.status()).toBe(200)
  for (const path of ["/api/", "/api/gacha/status/", "/api/pay/config", "/api/pay/quote"]) {
    const missing = await request.get(path, { maxRedirects: 0 })
    expect(missing.status()).toBe(404)
    expect(await missing.json()).toEqual({ error: "Not found" })
  }
  const wrongMethod = await request.get("/api/gacha/quote")
  expect(wrongMethod.status()).toBe(404)
  expect(await wrongMethod.json()).toEqual({ error: "Not found" })
})

test("Gacha shows the prize pool, the odds, the price with its network cost and one draw action", async ({
  page,
  request,
}) => {
  await answerRent(page)
  await page.goto("/?lang=en")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Luster Coin Pack")
  const draw = page.locator("#m-action").getByRole("button")
  await expect(draw).toHaveText("Draw now")
  await expect(page.locator(".machine").getByRole("button")).toHaveText(["Draw now"])
  await expect(page.getByRole("heading", { name: "Prize pool" })).toBeVisible()
  await expect(page.locator(".odds summary")).toBeVisible()
  const ev = page.locator(".gacha-stats dt").nth(2)
  await expect(ev.locator("[aria-hidden]")).toHaveText("EV")
  await expect(ev.locator(".sr-only")).toHaveText("Expected value")
  await expect(page.locator("#m-ev")).toHaveText(/^[$¥][\d.,]+$|^—$/)
  await expect(page.locator(".prize[data-serial]")).toHaveCount(100)
  const price = page.locator("#m-price")
  await expect(price).toHaveText(`${solAmount(drawPrice()!)} SOL`)
  await expect(page.locator(".network-cost dt")).toHaveText(
    "+ Network costs (account rent is returned later)",
  )
  // The limits of a draw belong to its proof. Nothing here explains them before a purchase.
  await expect(page.locator("main")).not.toContainText(/stop a draw|refund the price/)
  await expect(page.getByRole("switch")).toHaveCount(0)
  const body = page.locator("body")
  for (const gone of [
    "Index delayed",
    "Sign in to draw",
    "Free on Devnet",
    "Ticket",
    "Add SOL to draw",
    "How Luster works",
    "How a draw is decided",
  ])
    await expect(body).not.toContainText(gone)
  for (const name of ["How Luster works", "How a draw is decided"])
    await expect(page.getByRole("button", { name })).toHaveCount(0)
  await expect(draw).not.toContainText(/Free|\$|¥/)

  await page.locator('.prize[data-serial="10"]').click()
  const coin = page.locator("#coin-page")
  await expect(page).toHaveURL(/\/coins\/10/)
  await expect(coin.getByRole("heading", { level: 1 })).toHaveText("Korvia Owl")
  await expectCoinOwnership(coin, "In the pool")
  const chart = coin.getByRole("figure")
  await expect(chart).toHaveAttribute("aria-label", /Price history, 30D: latest [$¥][\d,.]+/)
  await expect(chart).toContainText("Demo data, not real sales")
  await expect(chart).toContainText(/Gacha value [$¥][\d,.]+/)
  await chart.getByRole("button", { name: "7D", exact: true }).click()
  await expect(chart).toHaveAttribute("aria-label", /Price history, 7D:/)
  await expect(coin.getByRole("tab")).toHaveText(["Details", "Proof", "Activity"])
  await coin.getByRole("tab", { name: "Proof" }).click()
  await expect(coin.getByRole("tabpanel")).toContainText("Prize pool")
  await expect(coin.getByRole("link", { name: "Draw now", includeHidden: true })).toHaveCount(0)

  const inventory = await request.get("/api/v3/inventory?limit=1")
  expect(inventory.status()).toBe(200)
  expect(await inventory.json()).toMatchObject({ edition: "V3", counts: { size: 100 }, limit: 1 })
})

const owls = [
  {
    serial: "01",
    name: "Theron Owl",
    address: assetAddress(1).toBase58(),
    metadataUri: ORIGIN + "/inventory/01.json?proof=theron",
  },
  {
    serial: "02",
    name: "Myrsa Owl",
    address: assetAddress(2).toBase58(),
    metadataUri: ORIGIN + "/inventory/02.json?proof=myrsa",
  },
] as const
const metadataLinkLabels = {
  en: "View metadata",
  ja: "メタデータを見る",
  "zh-CN": "查看元数据",
  ko: "메타데이터 보기",
}

async function coinGeometry(page: Page, scope: string) {
  return page.locator(scope).evaluate((root) => {
    const image = root.querySelector(".coin-photo img, :scope > img")!
    return [root.querySelector(".coin-photo") ?? image, image, root.querySelector("h1, h2")!].map(
      (element) => {
        const { x, y, width, height } = element.getBoundingClientRect()
        return { box: [x, y, width, height], transform: getComputedStyle(element).transform }
      },
    )
  })
}

function expectStableCoinGeometry(
  before: Awaited<ReturnType<typeof coinGeometry>>,
  after: Awaited<ReturnType<typeof coinGeometry>>,
) {
  const movement = before.flatMap(({ box }, i) =>
    box.map((value, j) => Math.abs(value - after[i].box[j])),
  )
  expect(Math.max(...movement), "largest frame, image or heading movement in CSS px").toBeLessThan(
    1,
  )
  expect(after.map(({ transform }) => transform)).toEqual(["none", "none", "none"])
}

test("coin detail keeps its first painted geometry through script and image loading", async ({
  page,
}) => {
  const scripts = Promise.withResolvers<void>()
  const photo = Promise.withResolvers<void>()
  await page.route("**/_next/static/chunks/*.js", async (route) => {
    await scripts.promise
    await route.continue()
  })
  await page.route(/\/(?:images\/coins\/owl-320|inventory\/images\/owl)\.webp$/, async (route) => {
    await photo.promise
    await route.continue()
  })
  try {
    await page.goto("/coins/01?lang=en", { waitUntil: "commit" })
    await expect(page.getByRole("heading", { name: "Theron Owl", exact: true })).toBeVisible()
    // Check the CSS-backed first layout with both app scripts and art held back.
    await expect(page.locator("body")).toHaveCSS("font-family", /Geist/)
    const first = await coinGeometry(page, "#coin-page")
    const image = page.getByRole("img", { name: /Theron Owl, illustrative photo/ })
    await expect(image).toHaveCSS("opacity", "0", { timeout: 2000 })
    photo.resolve()
    await image.evaluate((node: HTMLImageElement) => node.decode())
    await expect(image).toHaveCSS("opacity", "1")
    expectStableCoinGeometry(first, await coinGeometry(page, "#coin-page"))
    scripts.resolve()
    await expect(page.getByRole("tab", { name: "Details" })).toBeVisible()
    expectStableCoinGeometry(first, await coinGeometry(page, "#coin-page"))
  } finally {
    scripts.resolve()
    photo.resolve()
  }
})

test("standalone coin reveals its photo without requesting an external helper", async ({
  page,
  baseURL,
}) => {
  const photo = Promise.withResolvers<void>()
  const helperRequests: string[] = []
  const origin = new URL(baseURL!).origin
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (url.origin === origin && /^\/_next\/static\/workers\/[^/]+\.js$/.test(url.pathname)) {
      helperRequests.push(url.pathname)
    }
  })
  await page.route(/\/(?:images\/coins\/owl-320|inventory\/images\/owl)\.webp$/, async (route) => {
    await photo.promise
    await route.continue()
  })
  try {
    await page.goto("/coins/01?lang=en", { waitUntil: "commit" })
    await expect(page.getByRole("tab", { name: "Details" })).toBeVisible()
    const first = await coinGeometry(page, "#coin-page")
    const image = page.getByRole("img", { name: /Theron Owl, illustrative photo/ })
    await expect(image).toHaveCSS("opacity", "0", { timeout: 2000 })
    photo.resolve()
    const decodedWidth = await image.evaluate(async (node: HTMLImageElement) => {
      await node.decode()
      return node.naturalWidth
    })
    expect(decodedWidth).toBeGreaterThan(0)
    await expect(image).toHaveCSS("opacity", "1", { timeout: 2000 })
    await page.waitForLoadState("load")
    expect(helperRequests).toEqual([])
    expectStableCoinGeometry(first, await coinGeometry(page, "#coin-page"))
  } finally {
    photo.resolve()
  }
})

test("a pool that is still being filled is not sold out", async ({ page }) => {
  await page.route("**/api/v3/inventory?*", (route) =>
    route.fulfill({
      json: {
        index: { indexedAt: 1, pool: { seeded: 0, pending: 0, availableSerials: [] } },
        items: [],
      },
    }),
  )
  await page.goto("/?lang=en")
  await expect(page.locator("#m-action > button")).toHaveText("Not open now")
  await expect(page.locator("#m-left")).toHaveText("—")
  await page.goto("/market?lang=en")
  await expect(page.locator("#market-left")).toHaveText("—")
  await expect(page.locator(".market-catalog .prize[data-state=unknown]")).toHaveCount(100)
})

test("internal coin navigation keeps the photo placeholder until the image decodes", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  // Market reads the coins on screen ahead, photos included, so the photo is held before the page opens.
  const photo = Promise.withResolvers<void>()
  await page.route("**/inventory/images/nymph.webp", async (route) => {
    await photo.promise
    await route.continue()
  })
  try {
    await page.goto("/market?lang=en", { waitUntil: "domcontentloaded" })
    const sameDocument = await markDocument(page)
    const coin = page.locator('.market-catalog a.prize[href^="/coins/51"]').first()
    await expect(coin).toBeVisible()
    // The page answers presses. Before that, the link loads a new document.
    await expect(page.locator(".market-catalog .chip").first()).not.toHaveAttribute("aria-disabled")
    await coin.click()
    const frame = page.locator("#coin-page .coin-photo")
    await expect(frame).toHaveAttribute("data-photo", "pending", { timeout: 3_000 })
    photo.resolve()
    await expect(frame).toHaveAttribute("data-photo", "ready")
    expect(await sameDocument()).toBe(true)
  } finally {
    photo.resolve()
  }
})

test("coin detail keeps the skeleton and accessible name when its photo fails", async ({
  page,
}) => {
  const photo = Promise.withResolvers<void>()
  await page.route(/\/(?:images\/coins\/owl-320|inventory\/images\/owl)\.webp$/, async (route) => {
    await photo.promise
    await route.abort()
  })
  try {
    await page.goto("/coins/01?lang=ja", { waitUntil: "commit" })
    const detail = page.locator("#coin-page")
    const image = detail.getByRole("img", { name: "Theron Owl（架空のコインのイメージ写真）" })
    await expect(image).toHaveCSS("opacity", "0")
    const first = await coinGeometry(page, "#coin-page")
    photo.resolve()
    await expect(image).toHaveJSProperty("complete", true)
    await expect(image).toHaveJSProperty("naturalWidth", 0)
    await expect(image).toHaveCSS("opacity", "0")
    await expect(detail.locator(".coin-photo")).toHaveCSS("background-color", "rgb(233, 229, 218)")
    expectStableCoinGeometry(first, await coinGeometry(page, "#coin-page"))
  } finally {
    photo.resolve()
  }
})

test("coin detail sheet keeps its geometry through ownership and a failed image", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  const ownership = Promise.withResolvers<void>()
  const requested = Promise.withResolvers<void>()
  const photo = Promise.withResolvers<void>()
  await page.route("**/api/v3/assets/1", async (route) => {
    requested.resolve()
    await ownership.promise
    await route.fulfill({
      json: {
        pool: "pool",
        index: { indexedAt: Date.now() },
        asset: { serial: 1, id: "coin", minted: true, inEscrow: true },
        history: [],
      },
    })
  })
  // The pool uses the small thumbnail too. Let that request complete and fail only the large photo.
  await page.route("**/inventory/images/owl.webp", async (route) => {
    await photo.promise
    await route.abort()
  })
  try {
    await page.goto("/?coin=01&lang=en", { waitUntil: "domcontentloaded" })
    const dialog = page.getByRole("dialog", { name: "Theron Owl" })
    const expectChartGap = (phase: string) =>
      test.step(`price-to-chart gap ${phase}`, async () => {
        const gap = await dialog.locator(".chart-slot").evaluate((chart) => {
          const price = chart.parentElement!.querySelector(".coin-price")!
          return chart.getBoundingClientRect().top - price.getBoundingClientRect().bottom
        })
        expect(gap).toBeLessThanOrEqual(16)
      })
    await expect(dialog).toBeVisible()
    await requested.promise
    await test.step("the old text assertion passes while the ownership response is held", async () => {
      const status = dialog.locator(".chip-status")
      await expect(status).toHaveText("In the pool")
      await expect(status.locator(".sk")).toBeVisible()
    })
    const scope = "dialog[open]:has(.coin-photo)"
    const first = await coinGeometry(page, scope)
    await expect(dialog.locator(".sheet-actions")).toHaveCount(0)
    await expectChartGap("while the ownership response is held")
    ownership.resolve()
    await test.step("ownership settles before checking the loaded layout", () =>
      expectCoinOwnership(dialog, "In the pool"))
    await expect(dialog.locator(".sheet-actions")).toHaveCount(0)
    await expectChartGap("after ownership settles")
    const pending = await coinGeometry(page, scope)
    photo.resolve()
    const image = dialog.getByRole("img", {
      name: "Theron Owl, illustrative photo of a fictional coin",
    })
    await expect(image).toHaveJSProperty("complete", true)
    await expect(image).toHaveJSProperty("naturalWidth", 0)
    await expect(image).toHaveCSS("opacity", "0")
    await expect(dialog.locator(".coin-photo")).toHaveCSS("background-color", "rgb(233, 229, 218)")
    expectStableCoinGeometry(first, pending)
    expectStableCoinGeometry(first, await coinGeometry(page, scope))
  } finally {
    ownership.resolve()
    photo.resolve()
  }
})

test("standalone coin tab and share titles use the individual name", async ({ page, request }) => {
  const title = expect.configure({ soft: true, timeout: 1500 })
  for (const { serial, name } of owls) {
    const route = "/coins/" + serial
    await page.goto(route + "?lang=en")
    await expect(page.locator("#coin-page h1")).toHaveText(name)
    await title(page).toHaveTitle(name + " · Luster")
    await title(page.locator('meta[property="og:title"]')).toHaveAttribute(
      "content",
      name + " · Luster",
    )
    await title(page.locator('meta[name="twitter:title"]')).toHaveAttribute(
      "content",
      name + " · Luster",
    )
    const metadata = await request.get(`/inventory/${serial}.json`)
    await expect(metadata).toBeOK()
    expect(await metadata.json()).toMatchObject({
      name,
      external_url: ORIGIN + route,
    })
  }
})

test("each Owl keeps its name, language and Proof across Market and both detail URLs", async ({
  page,
}) => {
  for (const { serial, metadataUri } of owls) {
    await page.route(`**/api/v3/assets/${Number(serial)}`, async (route) => {
      const response = await route.fetch()
      const data = await response.json()
      data.asset.uri = metadataUri
      await route.fulfill({ response, json: data })
    })
  }
  const visible = expect.configure({ soft: true, timeout: 2000 })
  for (const path of ["/", "/market"]) {
    await page.goto(path + "?lang=en")
    for (const { serial, name } of owls) {
      const card = page.locator(`.prize[data-serial="${Number(serial)}"]`)
      await expect(card).toHaveAttribute("href", `/coins/${serial}?lang=en`)
      await visible(card.locator(".prize-name")).toHaveText(name)
      await visible(card.locator(".prize-row")).not.toContainText(/#\d+/)
      await card.click()
      await expect(page).toHaveURL(`/coins/${serial}?lang=en`)
      await visible(page.locator("#coin-page h1")).toHaveText(name)
      await page.goBack()
      await expect(page).toHaveURL(path + "?lang=en")
    }
  }

  for (const locale of locales) {
    const market = "/market?lang=" + locale
    await page.goto(market)
    for (const { serial, name, address, metadataUri } of owls) {
      for (const [path, level] of [
        [`/coins/${serial}?lang=${locale}`, 1],
        [`/?coin=${serial}&lang=${locale}`, 2],
      ] as const) {
        await page.goto(path)
        await expect(page).toHaveURL(path)
        await expect(page.locator("html")).toHaveAttribute("lang", locale)
        const detail = page.locator(level === 1 ? "#coin-page" : "dialog[open]")
        await visible(detail.getByRole("heading", { level })).toHaveText(name)
        const photoName = {
          en: `${name}, illustrative photo of a fictional coin`,
          ja: `${name}（架空のコインのイメージ写真）`,
          "zh-CN": `${name}（虚构硬币示意照片）`,
          ko: `${name}(가상 코인 예시 이미지)`,
        }[locale]
        await visible(detail.getByRole("img", { name: photoName, exact: true })).toHaveCount(1)
        if (level === 2) await visible(detail).toHaveAccessibleName(name)
        await visible(detail.getByRole("button", { name: /^Coin \d+$|^\d+$/ })).toHaveCount(0)
        await detail.getByRole("tab", { name: message("Proof", locale), exact: true }).click()
        const proof = detail.getByRole("tabpanel")
        await expect(proof.locator(`a[href*="${address}"]`)).toBeVisible()
        const metadataLink = proof.getByRole("link", {
          name: metadataLinkLabels[locale],
          exact: true,
        })
        await expect(metadataLink).toHaveAttribute("href", metadataUri)
        await page.goBack()
        await expect(page).toHaveURL(market)
        await expect(page.getByRole("dialog")).toHaveCount(0)
      }
    }
  }
})

test("Proof hides the metadata loading text from assistive technology", async ({ page }) => {
  const metadataUri = ORIGIN + "/inventory/52.json"
  for (const [path, scope] of [
    ["/coins/52?lang=en", "#coin-page"],
    ["/?coin=52&lang=en", "dialog[open]"],
  ]) {
    const assetUrl = "**/api/v3/assets/52"
    const release = Promise.withResolvers<void>()
    await page.route(
      assetUrl,
      async (route) => {
        await release.promise
        const response = await route.fetch()
        const data = await response.json()
        data.asset.uri = metadataUri
        await route.fulfill({ response, json: data })
      },
      { times: 1 },
    )
    const detail = page.locator(scope)
    const proof = detail.getByRole("tabpanel")
    let loading: string
    try {
      await Promise.all([page.waitForRequest(assetUrl), page.goto(path)])
      await detail.getByRole("tab", { name: "Proof", exact: true }).click()
      loading = await proof.ariaSnapshot()
    } finally {
      release.resolve()
    }

    expect(loading).toContain("Metadata")
    expect(loading).not.toContain("00.json")
    await expect(proof.getByRole("link", { name: "View metadata", exact: true })).toHaveAttribute(
      "href",
      metadataUri,
    )
  }
})

test("only a coin that a draw delivered says how it was selected", async ({ page }) => {
  const [pool, holder] = [Keypair.generate(), Keypair.generate()].map((key) =>
    key.publicKey.toBase58(),
  )
  const drawn = { kind: "transfer", from: pool, to: holder, signature: "sample", slot: 1 }
  const cases = {
    delivered: { inEscrow: false, history: [{ ...drawn, blockTime: 1 }] },
    "still in the pool": { inEscrow: true, history: [] },
    "without a draw in its history": { inEscrow: false, history: [] },
    unreadable: null,
  }
  for (const [name, detail] of Object.entries(cases)) {
    await page.route("**/api/v3/assets/12", (route) =>
      route.fulfill(
        detail
          ? {
              json: {
                pool,
                index: { indexedAt: Date.now() },
                asset: {
                  serial: 12,
                  id: pool,
                  indexed: true,
                  minted: true,
                  inEscrow: detail.inEscrow,
                  owner: detail.inEscrow ? pool : holder,
                },
                history: detail.history,
              },
            }
          : { status: 503, json: { error: "Unavailable" } },
      ),
    )
    await page.goto("/coins/12?lang=en")
    await page.getByRole("tab", { name: "Proof" }).click()
    const proof = page.getByRole("tabpanel")
    await expect(detail ? proof.getByText("Prize pool") : proof.getByRole("alert")).toBeVisible()
    await expect(proof.locator(".sk")).toHaveCount(0)
    await expect(proof.getByText("Luster VRF, verifiable"), name).toHaveCount(
      name === "delivered" ? 1 : 0,
    )
    await page.unrouteAll({ behavior: "wait" })
  }
})

test("a burned coin says so in its status and in Proof, and keeps how it was selected", async ({
  page,
}) => {
  const [pool, holder] = [Keypair.generate(), Keypair.generate()].map((key) =>
    key.publicKey.toBase58(),
  )
  const minted = { kind: "create", from: null, to: pool, signature: "mint", slot: 1, blockTime: 1 }
  const drawn = { ...minted, kind: "transfer", from: pool, to: holder, signature: "draw", slot: 2 }
  const burned = { ...drawn, kind: "burn", from: holder, to: null, signature: "burn", slot: 3 }
  const cases = [
    { history: [burned, drawn, minted], text: "Burned", tone: "", selection: 1 },
    // One transaction can deliver a coin and burn it. The index keeps one row for it.
    { history: [{ ...burned, from: pool }, minted], text: "Burned", tone: "", selection: 1 },
    { history: [burned, minted], text: "Burned", tone: "", selection: 0 },
    { history: [drawn, minted], text: "Not minted", tone: "warn", selection: 0 },
    { history: [], text: "Not minted", tone: "warn", selection: 0 },
  ]
  for (const { history, text, tone, selection } of cases) {
    const asset = { serial: 12, id: pool, minted: false, inEscrow: false, owner: null }
    const json = { pool, index: { indexedAt: Date.now() }, asset, history }
    await page.route("**/api/v3/assets/12", (route) => route.fulfill({ json }))
    await page.goto("/coins/12?lang=en")
    const name = history.map(({ kind }) => kind).join(", ") || "no history"
    const status = page.locator(".chip-status")
    await expect(status, name).toHaveText(text)
    await expect(status, name).toHaveAttribute("class", `chip-status ${tone}`)
    await page.getByRole("tab", { name: "Proof" }).click()
    const proof = page.getByRole("tabpanel")
    const owner = proof.locator(".tile").filter({ hasText: "Holder" })
    await expect(owner.getByRole("definition"), name).toHaveText(text)
    await expect(proof, name).not.toContainText(holder.slice(0, 4))
    await expect(proof.getByText("Luster VRF, verifiable"), name).toHaveCount(selection)
    await page.unrouteAll({ behavior: "wait" })
  }
})

test("signed out, Draw now opens Privy on the panel and on the phone's fixed bar", async ({
  page,
}) => {
  await page.goto("/?lang=en")
  await page.locator("#m-action").getByRole("button", { name: "Draw now" }).click()
  await expect(page.locator("#privy-modal-content")).toBeVisible()
  await expect(page.locator('#privy-modal-content input[type="email"]')).toBeVisible()
  await expect(page.getByRole("dialog", { name: "How Luster works" })).toHaveCount(0)
  await page.reload()
  const bar = page.locator("#draw-bar")
  if (!(await page.locator("#main-navigation .tab-icon").first().isVisible())) return
  await page.evaluate(() => scrollTo(0, 2000))
  await expect(bar).toBeVisible()
  await expect(bar.getByRole("button")).toHaveText("Draw now")
  await bar.getByRole("button").click()
  await expect(page.locator("#privy-modal-content")).toBeVisible()
})

test("the sign-in modal uses the current language after closing and reopening", async ({
  page,
}) => {
  await page.goto("/profile?lang=en")
  const header = page.getByRole("banner")
  const modal = page.locator("#privy-modal-content")
  const openSignIn = async (label: string) => {
    const entry = header.getByRole("button", { name: label, exact: true })
    await expect(entry).toHaveJSProperty("innerText", label, { timeout: 5000 })
    await entry.focus()
    await expect(entry).toBeFocused()
    await page.keyboard.press("Enter")
    await expect(modal.locator('input[type="email"]')).toBeVisible()
  }
  await openSignIn("Sign in")
  await expect(modal.getByText("Sign in to Luster", { exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(modal).toBeHidden()

  await openLanguageMenu(page)
  await page.getByRole("menuitem", { name: "日本語", exact: true }).click()
  await openSignIn("ログイン")
  await expect(modal.getByText("Lusterにログイン", { exact: true })).toBeVisible()
  await expect(modal.getByText("Devnetデモ。テスト用トークンのみ。")).toBeVisible()
  await expect(modal.getByRole("button", { name: "Google", exact: true })).toBeVisible()
})

// LUS-82: an inventory response that lands between pointer-down and pointer-up must not swallow the first press.
test("signed out, an inventory response during a press keeps Draw now opening Privy", async ({
  page,
}) => {
  let release!: () => void
  const inventoryGate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(
    "**/api/v3/inventory?**",
    async (route) => {
      await inventoryGate
      await route.fulfill({
        json: {
          index: {
            indexedAt: Date.now(),
            ageMs: 0,
            running: true,
            pool: { seeded: 100, pending: 0, availableSerials: [7, 29, 41] },
          },
        },
      })
    },
    { times: 1 },
  )
  await page.goto("/?lang=en")
  const draw = page.locator("#m-action").getByRole("button", { name: "Draw now" })
  await expect(draw).toBeEnabled()
  await draw.hover()
  await page.mouse.down()
  release()
  await expect(page.locator("#m-left")).toHaveText("3/100")
  await page.mouse.up()
  await expect(page.locator("#privy-modal-content")).toBeVisible()
})

async function mockPulls(page: Page, serials: number[], rates?: Rates) {
  const now = Math.floor(Date.now() / 1000)
  await page.route("**/api/v3/events?**", async (route) => {
    if (rates)
      await page.locator("html").evaluate((root, rates) => {
        root.dataset.rates = JSON.stringify(rates)
      }, rates)
    await route.fulfill({
      json: {
        items: serials.map((serial, i) => ({
          kind: "settle",
          ok: true,
          serials: [serial],
          signature: "e2e-pull-" + serial,
          blockTime: now - 600 * (i + 1),
        })),
        pages: 1,
      },
    })
  })
}
// The ticker exposes each pull once: three pulls are three buttons and three Tab stops, however often the row
// repeats them. Repeated cards carry aria-hidden="true" (Chromium ignores an empty aria-hidden).
async function expectTickerOnce(page: Page, names: string[]) {
  const ticker = page.locator(".ticker")
  await expect(ticker.getByRole("button")).toHaveCount(names.length)
  const originals = page.locator("#m-recent > li:not([aria-hidden]) button")
  await expect(async () => {
    await originals.first().focus()
    await expect(originals.first()).toBeFocused({ timeout: 1000 })
  }).toPass()
  const renderedNames = await originals.locator(".pull-text b").allTextContents()
  expect(renderedNames).toEqual(expect.arrayContaining(names))
  for (const repeat of await page.locator("#m-recent > li[aria-hidden]").all()) {
    await expect(repeat).toHaveAttribute("aria-hidden", "true")
    await expect(repeat.locator("button")).toHaveAttribute("tabindex", "-1")
  }
  const stops: string[] = []
  for (let i = 0; i < names.length + 1; i++) {
    stops.push(
      await page.evaluate(() =>
        document.activeElement?.closest("#m-recent")
          ? (document.activeElement.querySelector(".pull-text b")?.textContent ?? "")
          : "outside",
      ),
    )
    await page.keyboard.press("Tab")
  }
  expect(stops).toEqual([...renderedNames, "outside"])
  await page.locator("body").focus()
}
const offset = (page: Page) =>
  page.locator("#m-recent").evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).m41)

test("recent pulls run right to left as a ticker and pause under the pointer or focus", async ({
  page,
}) => {
  await mockPulls(page, [62, 15, 10])
  await page.goto("/?lang=en")
  const ticker = page.locator(".ticker")
  await expect(ticker).toHaveAttribute("data-mode", "run")
  // Three pulls repeat until the row is full, and each pull reaches assistive technology and Tab once.
  expect(await page.locator("#m-recent > li").count()).toBeGreaterThan(3)
  await expect(page.locator("#m-recent > li:not([aria-hidden])")).toHaveCount(3)
  await expectTickerOnce(page, ["Wrenford Dragon Rider", "Tiberra Laureate", "Korvia Owl"])
  // Each card shows the whole name, and the value never sits on the time.
  const card = ticker.getByRole("button", { name: /Wrenford Dragon Rider/ })
  await expect(card.locator(".pull-text b")).toHaveText("Wrenford Dragon Rider")
  expect(
    await card.evaluate((el) => {
      const name = el.querySelector<HTMLElement>(".pull-text b")!
      const text = el.querySelector(".pull-text")!.getBoundingClientRect()
      const value = el.querySelector(".pull-value")!.getBoundingClientRect()
      return name.scrollWidth <= name.clientWidth && text.right <= value.left
    }),
  ).toBe(true)
  const first = await offset(page)
  await page.waitForTimeout(1500)
  const second = await offset(page)
  expect(first - second).toBeGreaterThan(30)
  expect(first - second).toBeLessThan(90)
  if (!(await page.locator("#main-navigation .tab-icon").first().isVisible())) {
    await ticker.hover()
    // pause() applies on the next frame.
    await page.waitForTimeout(150)
    const held = await offset(page)
    await page.waitForTimeout(600)
    expect(await offset(page)).toBe(held)
    await page.mouse.move(0, 0)
  }
  await page.locator("#m-recent > li:not([aria-hidden]) button").first().focus()
  await page.waitForTimeout(150)
  const focused = await offset(page)
  await page.waitForTimeout(600)
  expect(await offset(page)).toBe(focused)
  await page.locator("#m-recent > li:not([aria-hidden]) button").first().blur()
  // A repeated card opens the same coin when its thumbnail is clickable. The phone shows the original cards.
  const box = (await page.locator(".ticker").boundingBox())!
  const repeat = page.locator(
    box.width > 700 ? "#m-recent > li[aria-hidden]" : "#m-recent > li:not([aria-hidden])",
  )
  const thumbnailInView = () =>
    repeat.evaluateAll(
      (cards, { left, right }) =>
        cards.findIndex((card) => {
          const hitX = card.getBoundingClientRect().left + 20
          return hitX >= left && hitX <= right
        }),
      { left: box.x + 32, right: box.x + box.width - 32 },
    )
  await expect
    .poll(thumbnailInView, { timeout: 30_000, intervals: [100] })
    .toBeGreaterThanOrEqual(0)
  const target = repeat.nth(await thumbnailInView())
  await target.locator("button").focus()
  await page.waitForTimeout(150)
  const name = await target.locator(".pull-text b").innerText()
  await target.locator("button").click({ position: { x: 20, y: 26 } })
  await expect(page.getByRole("dialog", { name }).getByRole("heading", { level: 2 })).toHaveText(
    name,
  )
})

test("recent pulls cross the clip edges smoothly behind a directly opened coin sheet", async ({
  page,
  browserName,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockPulls(page, [62, 15, 10])
  await page.goto("/?coin=62&lang=en")
  const dialog = page.getByRole("dialog", { name: "Wrenford Dragon Rider" })
  await expect(dialog).toBeVisible()
  const ticker = page.locator(".ticker")
  await expect(ticker).toHaveAttribute("data-mode", "run")
  const result = await ticker.evaluate(async (view) => {
    const track = view.querySelector("#m-recent")!
    const [first, second, third] = track.children
    const nextFrame = () => new Promise<number>(requestAnimationFrame)
    const clip = (card: Element) => {
      const { left, right } = card.getBoundingClientRect()
      const edge = view.getBoundingClientRect()
      return [Math.max(left, edge.left), Math.min(right, edge.right)] as const
    }
    const shifts: { signature: string | undefined; value: number }[] = []
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const shift = entry as PerformanceEntry & {
          hadRecentInput: boolean
          value: number
          sources: { node: Node | null }[]
        }
        if (shift.hadRecentInput) continue
        for (const { node } of shift.sources) {
          if (node instanceof HTMLElement && node.parentElement === track)
            shifts.push({ signature: node.dataset.signature, value: shift.value })
        }
      }
    })
    if (PerformanceObserver.supportedEntryTypes.includes("layout-shift"))
      observer.observe({ type: "layout-shift" })
    const frames = []
    let time = await nextFrame()
    const deadline = time + 15_000
    while (time < deadline) {
      frames.push({
        time,
        second: clip(second),
        third: clip(third),
        left: second.getBoundingClientRect().left,
      })
      if (!first.isConnected) break
      time = await nextFrame()
    }
    await nextFrame()
    await nextFrame()
    observer.disconnect()
    const [before, after] = frames.slice(-2)
    return {
      recycled: !first.isConnected,
      before,
      after,
      order: [...track.children].slice(0, 3).map((card) => (card as HTMLElement).dataset.signature),
      shifts,
    }
  })
  await test.info().attach("ticker frames", {
    body: JSON.stringify(result),
    contentType: "application/json",
  })
  expect(result.recycled).toBe(true)
  expect(result.order).toEqual(["e2e-pull-15", "e2e-pull-10", "e2e-pull-62"])
  const { before, after } = result
  // Each visible edge moves left at 40px/s or stays at the clip boundary.
  const travel = (after.time - before.time) * 0.04
  for (const name of ["second", "third"] as const) {
    expect(before[name][1] - before[name][0]).toBeGreaterThan(0)
    for (let edge = 0; edge < 2; edge++) {
      const movement = before[name][edge] - after[name][edge]
      expect(movement).toBeGreaterThanOrEqual(-0.1)
      expect(movement).toBeLessThanOrEqual(travel + 0.1)
    }
  }
  expect(before.left - after.left).toBeCloseTo(travel, 1)
  if (browserName === "chromium") expect(result.shifts).toEqual([])
  await expect(dialog).toBeVisible()
})

test("on a phone the whole footer scrolls clear of the fixed Draw bar", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/?lang=en")
  const bar = page.locator("#draw-bar")
  await page.evaluate(async () => {
    await document.fonts.ready
  })
  await expect(async () => {
    const { remainingScroll, footerTop, overlap } = await bar.evaluate(async (drawBar) => {
      const scroller = document.scrollingElement!
      scroller.scrollTo({ top: scroller.scrollHeight, behavior: "instant" })
      await new Promise(requestAnimationFrame)
      const footer = document.querySelector("footer")!.getBoundingClientRect()
      return {
        remainingScroll: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop,
        footerTop: footer.top,
        overlap: footer.bottom - drawBar.getBoundingClientRect().top,
      }
    })
    expect(await bar.isVisible(), "fixed Draw bar is visible").toBe(true)
    expect(remainingScroll, "distance from the bottom of the page").toBeLessThanOrEqual(0.5)
    expect(footerTop, "top of the footer is in the viewport").toBeGreaterThanOrEqual(0)
    expect(overlap, "footer overlap with the Draw bar").toBeLessThanOrEqual(0.5)
  }).toPass({ timeout: 30_000 })
})

test("with reduced motion the recent pulls stay still and scroll by hand", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  await mockPulls(page, [62, 15, 10])
  await page.goto("/?lang=en")
  await expect(page.locator(".ticker")).toHaveAttribute("data-mode", "still")
  await expect(page.locator("#m-recent > li")).toHaveCount(3)
  expect(await offset(page)).toBe(0)
  await page.waitForTimeout(1000)
  expect(await offset(page)).toBe(0)
  await expect(page.locator(".ticker")).toHaveCSS("overflow-x", "auto")
})

test("deep links open the coin page, and the retired ticket opens Market", async ({ page }) => {
  await page.goto("/coins/12")
  await expect(page).toHaveURL(/\/coins\/12$/)
  const coin = page.locator("#coin-page")
  await expect(coin.getByRole("heading", { level: 1 })).toHaveText("Castorin Laureate")
  await expect(coin.getByRole("tabpanel")).toContainText("Metal")
  await page.goto("/pay")
  await expect(page).toHaveURL(/\/market$/)
  await expect(page.getByRole("dialog")).toHaveCount(0)
})

test("the late pool odds leave the Market cards and Gacha summary in place", async ({ page }) => {
  for (const path of ["/market", "/"]) {
    const inventory = Promise.withResolvers<void>()
    const hold = async (route: import("@playwright/test").Route) => {
      await inventory.promise
      await route.fulfill({
        json: {
          index: {
            indexedAt: Date.now(),
            ageMs: 0,
            pool: { seeded: 100, pending: 0, availableSerials: [7, 29, 41] },
          },
        },
      })
    }
    await page.route("**/api/v3/inventory?**", hold)
    try {
      await page.goto(path + "?lang=en")
      await page.evaluate(() => document.fonts.ready)
      const stable =
        path === "/market"
          ? page.locator(".market-catalog .prizes > li").nth(7)
          : page.locator(".odds summary [data-legend]").nth(2)
      const first = await stable.boundingBox()
      expect(first).not.toBeNull()
      inventory.resolve()
      if (path === "/market")
        await expect(page.locator('[data-serial="7"]')).toContainText("Draw odds: 1/3")
      else await expect(page.locator("#m-left")).not.toHaveText("—")
      const second = await stable.boundingBox()
      expect({ x: second?.x, y: second?.y }).toEqual({ x: first?.x, y: first?.y })
    } finally {
      inventory.resolve()
      await page.unroute("**/api/v3/inventory?**", hold)
    }
  }
})

test("Market shows the actual pool odds on available coins", async ({ page }) => {
  let ageMs = 0
  let missing = false
  let running = false
  let availableSerials = [7, 29, 41]
  const refreshPosts: string[] = []
  await page.clock.install()
  await page.route("**/api/v3/refresh*", (route) => {
    refreshPosts.push(route.request().method())
    return route.fulfill({ status: 502, json: { code: "upstream", error: "RPC HTTP 429" } })
  })
  await page.route("**/api/v3/inventory?**", (route) =>
    missing
      ? route.fulfill({ status: 503, json: { error: "Unavailable" } })
      : route.fulfill({
          json: {
            index: {
              indexedAt: Date.now() - ageMs,
              ageMs,
              running,
              pool: { seeded: 100, pending: 0, availableSerials },
            },
          },
        }),
  )
  await page.goto("/market?lang=en")
  await expect(page.locator('[data-serial="7"]')).toContainText("Draw odds: 1/3")
  await expect(page.locator('[data-serial="10"]')).toContainText("Drawn")
  await expect(page.locator('[data-serial="10"]')).not.toContainText("1/3")
  await page.getByRole("button", { name: "In gacha" }).click()
  await expect(page.locator(".prize:visible")).toHaveCount(3)
  await page.getByRole("button", { name: "Sort & filter" }).click()
  await page.getByRole("radio", { name: "Coin number" }).check()
  await page.getByRole("button", { name: "Show 3 results" }).click()
  await expect(page.locator(".prize:visible").first()).toHaveAttribute("data-serial", "7")
  // A late index changes no wording: the odds read the same and nothing says the index is behind.
  ageMs = 600_000
  await page.reload()
  await expect(page.locator('[data-serial="7"]')).toContainText("Draw odds: 1/3")
  await expect(page.locator("#market-fresh")).toBeEmpty()
  await expect(page.locator("body")).not.toContainText(/Index delayed|Last indexed|Updated/)
  expect(refreshPosts).toEqual([])
  running = true
  await page.reload()
  await expect(page.locator('[data-serial="7"]')).toContainText("Draw odds: 1/3")
  availableSerials = [29, 41]
  running = false
  ageMs = 0
  await page.clock.fastForward(10_000)
  await expect(page.locator('[data-serial="7"]')).toContainText("Drawn")
  await expect(page.locator('[data-serial="29"]')).toContainText("Draw odds: 1/2")
  await expect(page.locator("#market-fresh")).toBeEmpty()
  expect(refreshPosts).toEqual([])
  missing = true
  await page.reload()
  await expect(page.locator("#market-fresh")).toContainText("Pool unavailable")
  await expect(page.locator(".prizes")).not.toContainText("1/3")
})

test.describe("Gacha retry on touch screens", () => {
  test.use({ isMobile: true, hasTouch: true, deviceScaleFactor: 3 })

  for (const width of [360, 390]) {
    test(`tapping the Retry hit area re-reads the pool once at ${width}px`, async ({
      page,
      baseURL,
    }) => {
      await page.setViewportSize({ width, height: 844 })
      const pool = new URL("/api/v3/inventory?page=1&limit=1&status=all", baseURL)
      let reads = 0
      await page.route(pool.href, (route) => {
        if (route.request().method() !== "GET") return route.continue()
        reads++
        return route.fulfill({ status: 503, json: { error: "Unavailable" } })
      })

      try {
        for (const edge of ["top-left", "bottom-right"]) {
          await test.step(edge, async () => {
            await page.goto("/?lang=ja")
            const retry = page.getByRole("button", { name: "再試行", exact: true })
            await expect(retry).toBeVisible()
            const scrollY = await page.evaluate(async () => {
              await document.fonts.ready
              return window.scrollY
            })
            expect(scrollY).toBe(0)
            const odds = page.locator(".odds")
            await expect(odds).toHaveJSProperty("open", false)
            const box = (await retry.boundingBox())!
            const right = box.x + box.width
            const point =
              edge === "top-left"
                ? { x: right - 43, y: Math.ceil(box.y - 4) }
                : { x: right - 1, y: box.y + 39.5 }
            const directHit = await retry.evaluate(
              (button, { x, y }) => document.elementFromPoint(x, y) === button,
              point,
            )
            await page.evaluate(() => {
              document.addEventListener(
                "click",
                (event) => {
                  const target =
                    event.target instanceof Element ? event.target.closest("button,summary") : null
                  if (event.isTrusted && target?.matches("#m-fresh button")) {
                    document.documentElement.dataset.retryTap = "true"
                  }
                },
                { capture: true, once: true },
              )
            })

            const readsBeforeTap = reads
            await page.touchscreen.tap(point.x, point.y)
            expect(directHit).toBe(true)
            await expect(page.locator("html")).toHaveAttribute("data-retry-tap", "true", {
              timeout: 3000,
            })
            await expect.poll(() => reads - readsBeforeTap).toBe(1)
            await expect(odds).toHaveJSProperty("open", false)
          })
        }
      } finally {
        await page.unroute(pool.href)
      }
    })
  }
})

test("changing Market to English keeps the draw in English", async ({ page }) => {
  await answerRent(page)
  let allowScripts!: () => void
  const paused = new Promise<void>((resolve) => {
    allowScripts = resolve
  })
  await page.route("**/*.js*", async (route) => {
    await paused
    await route.continue()
  })
  const menu = page.locator(".menu-trigger")
  try {
    await page.goto("/market?lang=ja", { waitUntil: "commit" })
    await expect(menu).toBeDisabled()
  } finally {
    allowScripts()
  }
  await expect(menu).toBeEnabled()
  const gold = page
    .locator('[data-market-filter="metal"] label')
    .filter({ has: page.locator('input[value="Gold"]') })
  await expect(gold).toHaveText("金")
  await openLanguageMenu(page)
  await page.locator("#site-menu-panel").getByRole("menuitem", { name: "English" }).click()
  await expect(gold).toHaveText("Gold")
  await expect(page.locator('[data-market-filter="metal"] legend')).toHaveText("Metal")
  await page.getByRole("link", { name: "Draw now" }).click()
  await expect(page).toHaveURL(/\/\?lang=en$/)
  await expect(page.locator("html")).toHaveAttribute("lang", "en")
  await expect(page.locator("#privy-modal-content")).toBeVisible()
})

async function expectIdlePack(page: Page) {
  const stage = page.locator("#m-stage")
  await expect(stage.locator("img")).toHaveAttribute("src", "/gacha/pack.webp", { timeout: 5000 })
  await expect(stage.locator("video[loop] source")).toHaveAttribute(
    "src",
    "/gacha/idle-loop-4x5.mp4",
  )
  await stage.scrollIntoViewIfNeeded()
  await expect
    .poll(() =>
      stage
        .locator("video")
        .evaluate((video: HTMLVideoElement) => !video.paused && video.currentTime > 0),
    )
    .toBe(true)
  await expect(page.locator(".machine")).not.toContainText(/You drew|You received/)
  await expect(page.locator("#m-action").getByText("Details", { exact: true })).toHaveCount(0)
}

test("a restored draw records the recipient even after the coin changes hands", async ({
  page,
}) => {
  const wallet = Keypair.generate()
  const recipient = wallet.publicKey.toBase58()
  const holder = Keypair.generate().publicKey.toBase58()
  const pool = "EUr22n9XtnfKPqJoZCQNj4W1fLQ3TEY5QHpWQ3t9svsr"
  const saved = savedPurchase(recipient)
  await injectWallet(page, wallet)
  await savePurchases(page, recipient, [saved])
  await page.route("**/api/v3/assets/10", (route) =>
    route.fulfill({
      json: {
        pool,
        index: { indexedAt: Date.now() },
        asset: {
          serial: 10,
          id: "29mfpyH4zepMQZPUDLTpHgguFDuYAVqPHvuHzYpM4hxP",
          indexed: true,
          minted: true,
          inEscrow: false,
          owner: holder,
        },
        history: [],
      },
    }),
  )
  await page.route(/\/api\/v3\/inventory\?.*\bowner=/, (route) =>
    route.fulfill({
      json: {
        index: { indexedAt: Date.now(), running: false },
        items: [{ serial: 79, metadata: metadata(79), minted: true, owner: recipient }],
        pages: 1,
        total: 1,
      },
    }),
  )
  await page.route("https://api.devnet.solana.com/**", (route) =>
    route.fulfill({
      json: {
        jsonrpc: "2.0",
        id: route.request().postDataJSON().id,
        result: { context: { slot: 1 }, value: 100000000 },
      },
    }),
  )
  await page.goto("/?lang=en&signer=injected")
  await page.locator(".account button").click()
  await expect(page.locator("#m-action button").first()).toHaveText("Draw now")
  await expectIdlePack(page)
  await page.goto("/profile?lang=en&signer=injected")
  await page.locator(".account button").click()
  // The coin's card, not the placeholders of the same shape shown while the coins load.
  const card = page.locator("#p-coins button.prize")
  await expect(card.locator(".prize-name")).toHaveText("Rialva Mandorla Ducat")
  await expect(card.locator(".prize-row")).not.toContainText("#79")
  await card.click()
  const coin = page.getByRole("dialog", { name: "Rialva Mandorla Ducat" })
  await expect(
    coin.getByRole("img", { name: /Rialva Mandorla Ducat, illustrative photo/ }),
  ).toHaveCSS("opacity", "1")
  await coin.getByRole("button", { name: "Close" }).click()
  await page.getByText("Pulls", { exact: true }).click()
  await page.locator("#p-pulls").getByRole("button", { name: "Korvia Owl" }).click()
  const result = page.getByRole("dialog", { name: "Korvia Owl" })
  await expect(result.getByRole("heading", { level: 2 })).toHaveText("Korvia Owl")
  await result.locator(".proof summary").click()
  await expect(result.locator(".checks")).toContainText(
    `Received by your wallet ${recipient.slice(0, 4)}…${recipient.slice(-4)}`,
  )
  await expect(
    result
      .locator(".facts dt")
      .filter({ hasText: /^Receipt$/ })
      .locator("+ dd a"),
  ).toHaveAttribute("href", new RegExp(saved.ticket))
  await page.goto("/coins/10?lang=en")
  await page.getByRole("tab", { name: "Proof" }).click()
  await expect(page.getByRole("tabpanel").locator("a").first()).toHaveAttribute(
    "href",
    new RegExp(holder),
  )
})

test("a whole Profile pull row opens its result and Proof from one keyboard target", async ({
  page,
  isMobile,
}, testInfo) => {
  const wallet = Keypair.generate()
  const address = wallet.publicKey.toBase58()
  await injectWallet(page, wallet, {
    beforeSign: () => {
      throw new Error("Read-only test")
    },
  })
  const saved = savedPurchase(address)
  await savePurchases(page, address, [
    saved,
    savedPurchase(address, { serial: 62, ticket: address }),
  ])
  await page.route("https://api.devnet.solana.com/**", (route) =>
    route.fulfill({
      json: {
        jsonrpc: "2.0",
        id: route.request().postDataJSON().id,
        result: { context: { slot: 1 }, value: 100000000 },
      },
    }),
  )
  await page.goto("/profile?lang=en&signer=injected")
  await page.locator(".account button").click()
  await page.getByText("Pulls", { exact: true }).click()
  const rows = page.locator("#p-pulls .rows li")
  await expect(rows).toHaveCount(2)
  const receipt = rows.nth(0)
  const sheet = page.locator("dialog[open]")
  const result = page.getByRole("dialog", { name: "Korvia Owl" })
  const openProof = async () => {
    await expect(result).toBeVisible({ timeout: 5000 })
    await expect(result.getByRole("heading", { name: "Korvia Owl", exact: true })).toBeVisible()
    await result.getByText("Proof", { exact: true }).click()
    const proofReceipt = result
      .locator(".facts dt")
      .filter({ hasText: /^Receipt$/ })
      .locator("+ dd a")
    await expect(proofReceipt).toBeVisible()
    await expect(proofReceipt).toHaveAttribute(
      "href",
      `https://explorer.solana.com/address/${saved.ticket}?cluster=devnet`,
    )
  }
  // Tap on a phone, click on a desktop: the blank middle of the row, well clear of the title and the Tx link,
  // then the tier label under the title.
  const pressRow = async (row: typeof receipt, part: "blank" | "tier") => {
    const r = (await row.boundingBox())!
    const t = (await row.locator(".tier-label").boundingBox())!
    const position =
      part === "blank"
        ? { x: r.width * 0.7, y: r.height / 2 }
        : { x: t.x - r.x + t.width / 2, y: t.y - r.y + t.height / 2 }
    if (isMobile) await row.tap({ position })
    else await row.click({ position })
  }

  for (const part of ["blank", "tier"] as const) {
    await pressRow(receipt, part)
    await openProof()
    if (part === "blank") {
      await testInfo.attach("draw-result-and-proof", {
        body: await page.screenshot({ scale: "css" }),
        contentType: "image/png",
      })
    }
    await page.keyboard.press("Escape")
    await expect(sheet).toHaveCount(0)
  }
  // One keyboard target per receipt; Enter and Space both open the result.
  const target = receipt.getByRole("button")
  await expect(target).toHaveCount(1)
  for (const key of ["Enter", "Space"]) {
    await target.focus()
    await page.keyboard.press(key)
    await openProof()
    await page.keyboard.press("Escape")
    await expect(sheet).toHaveCount(0)
  }
  // The row's top and bottom edges hit that target, at least 44px apart; the Tx link stays its own target.
  const hits = await receipt.evaluate((row) => {
    const r = row.getBoundingClientRect()
    const button = row.querySelector("button")
    const at = (y: number) => document.elementFromPoint(r.left + r.width / 2, y)?.closest("button")
    const link = row.querySelector("a")!
    const tx = link.getBoundingClientRect()
    return {
      height: r.bottom - r.top,
      top: at(r.top + 2) === button,
      bottom: at(r.bottom - 2) === button,
      tx: document.elementFromPoint(tx.left + tx.width / 2, tx.top + tx.height / 2) === link,
    }
  })
  expect(hits.height).toBeGreaterThanOrEqual(44)
  expect(hits).toMatchObject({ top: true, bottom: true, tx: true })
  const tx = receipt.getByRole("link", { name: "Tx" })
  const txUrl = `https://explorer.solana.com/tx/${saved.signature}?cluster=devnet`
  await expect(tx).toHaveAttribute("href", txUrl)
  await page.context().route(txUrl, (route) => route.fulfill({ body: "Transaction fixture" }))
  const popup = page.waitForEvent("popup", { timeout: 10_000 })
  if (isMobile) await tx.tap()
  else await tx.click()
  const transaction = await popup
  await expect(transaction).toHaveURL(txUrl)
  await expect(sheet).toHaveCount(0)
  await transaction.close()
})

test("a Profile refund links its transaction only when the record knows it", async ({ page }) => {
  const wallet = Keypair.generate()
  const address = wallet.publicKey.toBase58()
  await injectWallet(page, wallet, {
    beforeSign: () => {
      throw new Error("Read-only test")
    },
  })
  const { signature, at } = savedPurchase(address)
  await savePurchases(
    page,
    address,
    [],
    [
      { ticket: "linked", paid: 120_000, at, signature },
      { ticket: "unlinked", paid: 120_000, at: at - 1_000 },
    ],
  )
  await page.route("https://api.devnet.solana.com/**", (route) =>
    route.fulfill({
      json: {
        jsonrpc: "2.0",
        id: route.request().postDataJSON().id,
        result: { context: { slot: 1 }, value: 100000000 },
      },
    }),
  )
  await page.goto("/profile?lang=en&signer=injected")
  await page.locator(".account button").click()
  await page.getByText("Pulls", { exact: true }).click()
  const rows = page.locator("#p-pulls .rows li")
  await expect(rows).toContainText(["Refunded 0.00012 SOL", "Refunded 0.00012 SOL"])
  await expect(rows.nth(0).getByRole("link", { name: "Tx" })).toHaveAttribute(
    "href",
    `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
  )
  await expect(rows.nth(1).getByRole("link")).toHaveCount(0)
})

test("Profile asks a signed-out visitor to sign in", async ({ page }) => {
  await page.goto("/profile")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Profile")
  await expect(page.getByText("Sign in to see your coins")).toBeVisible()
  await page.getByText("Pulls", { exact: true }).click()
  await expect(page.getByText("Sign in to see your pulls")).toBeVisible()
})

test("both pages expose their main heading and canonical URL before JavaScript runs", async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({ javaScriptEnabled: false, baseURL })
  try {
    const page = await context.newPage()
    for (const path of ["/", "/market", "/profile"]) {
      await page.goto(path)
      expect(await page.locator("main h1").count()).toBe(1)
      await expect(page.locator('head meta[name="description"]')).toHaveAttribute("content", /\S/)
      await expect(page.locator('head link[rel="canonical"]')).toHaveAttribute(
        "href",
        ORIGIN + path + "?lang=en",
      )
    }
    // The prize pool is in the first HTML, with its images' dimensions.
    await page.goto("/")
    await expect(page.locator(".prize[data-serial] img[width][height]")).toHaveCount(100)
    await page.goto("/coins/01?lang=en")
    await expect(page.locator("#coin-page h1")).toHaveText("Theron Owl")
  } finally {
    await context.close()
  }
})

for (const path of ["/", "/?coin=62"]) {
  test(`the desktop draw panel stays put when ${path} streams the pool after first paint`, async ({
    baseURL,
    browserName,
    page,
    request,
  }) => {
    test.skip(browserName !== "chromium", "Chromium reports LayoutShift performance entries")
    await page.setViewportSize({ width: 1440, height: 900 })
    const upstream = new URL(baseURL!)
    const doc = await request.get(new URL(path, upstream).href)
    expect(doc.status()).toBe(200)
    const html = await doc.text()
    const split = html.indexOf('<section class="pool"')
    expect(split).toBeGreaterThan(html.indexOf('id="m-stage"'))
    const tail = Promise.withResolvers<void>()
    const forward = upstream.protocol === "https:" ? requestHTTPS : requestHTTP
    const server = createServer((incoming, outgoing) => {
      const url = new URL(incoming.url!, upstream)
      if (incoming.headers["sec-fetch-mode"] === "navigate" && url.pathname === "/") {
        outgoing.writeHead(200, { "content-type": "text/html; charset=utf-8" })
        outgoing.write(html.slice(0, split))
        void tail.promise.then(() => outgoing.end(html.slice(split)))
        return
      }
      const proxied = forward(
        url,
        { method: incoming.method, headers: { ...incoming.headers, host: upstream.host } },
        (response) => {
          outgoing.writeHead(response.statusCode!, response.headers)
          response.pipe(outgoing)
        },
      )
      proxied.on("error", () => outgoing.destroy())
      outgoing.on("close", () => proxied.destroy())
      incoming.pipe(proxied)
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    try {
      const address = server.address()
      if (!address || typeof address === "string") throw new Error("Stream test server has no port")
      await page.addInitScript(() => {
        const shifts: unknown[] = []
        Object.assign(window, { drawPanelShifts: shifts })
        const rect = ({ x, y, width, height }: DOMRectReadOnly) =>
          [x, y, width, height].map(Math.round)
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            const shift = entry as PerformanceEntry & {
              value: number
              hadRecentInput: boolean
              sources: {
                node: Node | null
                previousRect: DOMRectReadOnly
                currentRect: DOMRectReadOnly
              }[]
            }
            if (shift.hadRecentInput) continue
            shifts.push({
              time: Math.round(shift.startTime),
              value: shift.value,
              sources: shift.sources.map(({ node, previousRect, currentRect }) => ({
                element: node instanceof Element ? node.tagName + "." + node.className : null,
                parent: node instanceof Element ? node.parentElement?.id : null,
                before: rect(previousRect),
                after: rect(currentRect),
              })),
            })
          }
        }).observe({ type: "layout-shift", buffered: true })
      })
      await page.goto(`http://127.0.0.1:${address.port}${path}`, { waitUntil: "commit" })
      const stage = page.locator("#m-stage")
      await expect(stage).toHaveCSS("position", "relative")
      await expect(stage.locator("img")).toHaveJSProperty("complete", true)
      await expect(page.locator(".pool")).toHaveCount(0)
      const stageRect = () =>
        stage.evaluate(async (node) => {
          await document.fonts.ready
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          )
          const { x, y, width, height } = node.getBoundingClientRect()
          return [x, y, width, height].map(Math.round)
        })
      const before = await stageRect()
      tail.resolve()
      await expect(page.getByRole("heading", { name: "Prize pool", exact: true })).toBeAttached()
      if (path.includes("coin="))
        await expect(page.getByRole("dialog", { name: "Wrenford Dragon Rider" })).toBeVisible()
      const after = await stageRect()
      const shifts = await page.evaluate(
        () => (window as unknown as { drawPanelShifts: { value: number }[] }).drawPanelShifts,
      )
      const cls = shifts.reduce((sum, shift) => sum + shift.value, 0)
      console.log(JSON.stringify({ path, before, after, cls, shifts }))
      expect(before).toEqual(after)
      expect(cls).toBeLessThanOrEqual(0.01)
    } finally {
      tail.resolve()
      server.closeAllConnections()
      server.close()
    }
  })
}

const gachaPrices = {
  en: { rates: { JPY: 2000, USD: 12.36 }, max: "$12.36" },
  ja: { rates: { JPY: 2000 }, max: "￥2,000" },
  "zh-CN": { rates: { JPY: 1, CNY: 0.5 }, max: "CN¥1,000.00" },
  ko: { rates: { JPY: 1, KRW: 14.2531 }, max: "₩28,506" },
} satisfies Record<Locale, { rates: Rates; max: string }>

async function holdNewsreader(page: Page) {
  const response = Promise.withResolvers<void>()
  let requested = false
  await page.route(/\/fonts\/Newsreader(?:-latin)?\.woff2$/, async (route) => {
    requested = true
    await response.promise
    await route.continue()
  })
  return {
    async waitForFirstPaint() {
      await expect
        .poll(
          () => page.evaluate(() => performance.getEntriesByName("first-contentful-paint").length),
          {
            message: "first-contentful-paint before releasing Newsreader",
            timeout: 10_000,
          },
        )
        .toBeGreaterThan(0)
      await expect
        .poll(() => requested, {
          message: "captured a Newsreader request before releasing it",
          timeout: 5_000,
        })
        .toBe(true)
    },
    release: response.resolve,
  }
}

async function waitForNewsreader(page: Page, selector: string) {
  return page.locator(selector).evaluate(async (heading) => {
    // Let the callers that inspect rendered fonts reach their assertions even on a load failure.
    const [result] = await Promise.allSettled([
      document.fonts.load(
        getComputedStyle(heading).fontSize + " Newsreader",
        heading.textContent ?? "",
      ),
    ])
    return result.status === "fulfilled" ? result.value.length : 0
  })
}

async function checkGachaLoading(
  page: Page,
  lang: Locale,
  width: number,
  first: "fonts" | "inventory",
) {
  await page.setViewportSize({ width, height: 900 })
  await page.emulateMedia({ reducedMotion: "reduce" })
  const { rates, max } = gachaPrices[lang]
  await mockPulls(page, [51, 29, 41], rates)
  const fonts = Promise.withResolvers<void>()
  const newsreader = await holdNewsreader(page)
  const inventory = Promise.withResolvers<void>()
  const errors: string[] = []
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text())
  })
  page.on("pageerror", (error) => errors.push(error.message))
  await page.route(/\/fonts\/Geist(?:Mono)?(?:-latin)?\.woff2$/, async (route) => {
    await fonts.promise
    await route.continue()
  })
  await page.route("**/api/v3/inventory?**", async (route) => {
    await inventory.promise
    await route.fulfill({
      json: {
        index: {
          indexedAt: Date.now(),
          ageMs: 0,
          pool: { seeded: 100, availableSerials: [7, 29, 41] },
        },
      },
    })
  })
  await page.addInitScript(() => {
    const rect = ({ x, y, width, height }: DOMRectReadOnly) => [x, y, width, height]
    const shifts: { at: number; value: number; sources: object[] }[] = []
    Object.assign(window, { gachaShifts: shifts })
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const shift = entry as PerformanceEntry & {
          value: number
          hadRecentInput: boolean
          sources: {
            node: Node | null
            previousRect: DOMRectReadOnly
            currentRect: DOMRectReadOnly
          }[]
        }
        if (!shift.hadRecentInput)
          shifts.push({
            at: shift.startTime,
            value: shift.value,
            sources: shift.sources.map(({ node, previousRect, currentRect }) => {
              const el = node instanceof Element ? node : node?.parentElement
              return {
                element: el ? `${el.tagName}#${el.id}.${el.className}` : "",
                before: rect(previousRect),
                after: rect(currentRect),
              }
            }),
          })
      }
    }).observe({ type: "layout-shift", buffered: true })
  })
  const shifts = () => page.evaluate(() => Reflect.get(window, "gachaShifts"))
  const expectedValue = page.locator("#m-ev")
  const expectedValueGeometry = () =>
    expectedValue.evaluate((node) => {
      const { x, y, width, height } = node.getBoundingClientRect()
      const text = document.createRange()
      text.selectNodeContents(node)
      const { left, right } = text.getBoundingClientRect()
      return { x, y, width, height, fits: left >= x && right <= x + width }
    })
  const prices = page.locator("#m-recent .pull-value")
  const pricesFit = () =>
    prices.evaluateAll((nodes) =>
      nodes.every((price) => {
        const text = document.createRange()
        text.selectNodeContents(price)
        const { left, right } = text.getBoundingClientRect()
        const column = price.getBoundingClientRect()
        return left >= column.left && right <= column.right
      }),
    )
  const boxes = () =>
    page
      .locator(
        ".site-header, #main-navigation, #content, #machine-title, #m-action .btn-draw, .gacha-stats, .coin-filters, " +
          ".odds [data-legend], .ticker, #m-recent > li, #m-recent .pull, .pull-text b, .pull-text small, .pull-value" +
          (lang === "ja" ? ", .coin-filters .chip" : ""),
      )
      .evaluateAll(async (nodes) => {
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        )
        return nodes.map((node) => {
          const { x, y, width, height } = node.getBoundingClientRect()
          return [x, y, width, node.id === "content" ? 0 : height]
        })
      })
  try {
    await page.goto(`/?lang=${lang}`, { waitUntil: "commit" })
    await expect(page.locator(".coin-filters .chip").first()).toBeVisible()
    await expect(page.locator("#m-action .btn-draw")).toBeVisible()
    await expect(prices).toHaveCount(3)
    await expect(prices.first()).toHaveText(max)
    await expect(page.locator("#m-left")).toHaveText("—")
    await expect(expectedValue).toHaveText("—")
    await newsreader.waitForFirstPaint()
    const before = await boxes()
    const expectedValueBefore = await expectedValueGeometry()
    expect(await pricesFit(), "prices fit before either response").toBe(true)
    newsreader.release()
    await waitForNewsreader(page, "#machine-title")
    const afterNewsreader = await boxes()
    const cdp = await page.context().newCDPSession(page)
    await cdp.send("DOM.enable")
    await cdp.send("CSS.enable")
    const { root } = await cdp.send("DOM.getDocument")
    const { nodeId: titleNode } = await cdp.send("DOM.querySelector", {
      nodeId: root.nodeId,
      selector: "#machine-title",
    })
    const { fonts: titleFonts } = await cdp.send("CSS.getPlatformFontsForNode", {
      nodeId: titleNode,
    })
    expect(titleFonts, "#machine-title should render in Newsreader").toContainEqual(
      expect.objectContaining({
        familyName: expect.stringMatching(/^Newsreader(?: \d+pt)?$/),
        isCustomFont: true,
      }),
    )
    expect(afterNewsreader, "rectangles after Newsreader").toEqual(before)
    expect(await shifts(), "layout shifts after Newsreader").toEqual([])
    for (const release of [first, first === "fonts" ? "inventory" : "fonts"]) {
      if (release === "fonts") {
        fonts.resolve()
        await page.evaluate(() => document.fonts.ready)
      } else {
        inventory.resolve()
        await expect(page.locator("#m-left")).toHaveText(/^3\//)
        if (lang === "zh-CN") await expect(expectedValue).toHaveText("CN¥95.00")
        else await expect(expectedValue).not.toHaveText("—")
      }
      expect(await boxes(), `rectangles after ${release}`).toEqual(before)
      expect(await expectedValueGeometry(), `expected value after ${release}`).toEqual({
        ...expectedValueBefore,
        fits: true,
      })
      expect(await pricesFit(), `prices fit after ${release}`).toBe(true)
      expect(await shifts(), `layout shifts after ${release}`).toEqual([])
    }
    expect(
      await page.locator(".odds [data-legend]").evaluateAll((nodes) =>
        nodes.map((node) => {
          const { width, height } = node.getBoundingClientRect()
          return [width, height]
        }),
      ),
    ).toEqual(Array.from({ length: 4 }, () => [50, 20]))
    // Names and times are set in Geist; the price is data, set in Geist Mono (lp DESIGN.md).
    for (const [selector, familyName] of [
      [".pull-text b", "Geist"],
      [".pull-text small", "Geist"],
      [".pull-value", "Geist Mono"],
    ]) {
      const { nodeIds } = await cdp.send("DOM.querySelectorAll", { nodeId: root.nodeId, selector })
      expect(nodeIds).toHaveLength(3)
      for (const nodeId of nodeIds) {
        const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId })
        expect(fonts, selector).toContainEqual(
          expect.objectContaining({ familyName, isCustomFont: true }),
        )
      }
    }
    expect(errors).toEqual([])
  } finally {
    newsreader.release()
    fonts.resolve()
    inventory.resolve()
  }
}

for (const lang of locales) {
  // At 430px in English, 354px in Chinese and 384px in Korean, the cost label can take one line in a fallback font and two
  // in Geist, or the reverse.
  const phones = { en: [390, 430], ja: [390], "zh-CN": [354, 360, 390], ko: [384, 390] }[lang]
  for (const width of [...phones, 1440]) {
    for (const first of ["fonts", "inventory"] as const) {
      test(`Gacha stays in place in ${lang} at ${width}px when ${first} arrive first`, async ({
        browserName,
        page,
      }) => {
        test.skip(
          browserName !== "chromium",
          "Requires Chromium layout-shift entries and font data",
        )
        await checkGachaLoading(page, lang, width, first)
      })
    }
  }
}

const cjkHeadingLocales = { ja: "Japanese", "zh-CN": "Simplified Chinese", ko: "Korean" }
for (const [locale, language] of Object.entries(cjkHeadingLocales)) {
  for (const path of ["/market", "/profile", "/__font-test-not-found", "/coins/01"]) {
    for (const width of [390, 1440]) {
      test(`${language} heading at ${path} stays in place at ${width}px when Newsreader arrives`, async ({
        page,
        browserName,
      }) => {
        test.skip(browserName !== "chromium", "Requires Chromium's platform font data")
        await page.setViewportSize({ width, height: 900 })
        await page.emulateMedia({ reducedMotion: "reduce" })
        const scripts = Promise.withResolvers<void>()
        await page.route("**/_next/static/chunks/*.js", async (route) => {
          await scripts.promise
          await route.continue()
        })
        const newsreader = await holdNewsreader(page)
        const selector = "#content h1"
        const heading = page.locator(selector)
        const textTops = () =>
          heading.evaluate(async (element) => {
            await new Promise<void>((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
            )
            const range = document.createRange()
            range.selectNodeContents(element)
            return Array.from(range.getClientRects(), ({ top }) => top)
          })
        try {
          await page.goto(path + "?lang=" + locale, { waitUntil: "commit" })
          await expect(heading).toBeVisible()
          await newsreader.waitForFirstPaint()
          const before = await textTops()
          newsreader.release()
          expect(
            await waitForNewsreader(page, selector),
            "Newsreader must load a face for the heading text",
          ).toBeGreaterThan(0)
          const after = await textTops()
          // Newsreader has no CJK glyphs. Shape a Latin glyph using the same heading stack
          // outside the measured heading to verify that Chromium actually renders with Newsreader.
          const probeSelector = "#heading-font-probe"
          await heading.evaluate((element) => {
            const probe = document.createElement("span")
            probe.id = "heading-font-probe"
            probe.textContent = "A"
            probe.style.font = getComputedStyle(element).font
            probe.style.position = "fixed"
            probe.style.left = "-10000px"
            document.body.append(probe)
          })
          await waitForNewsreader(page, probeSelector)
          const cdp = await page.context().newCDPSession(page)
          await cdp.send("DOM.enable")
          await cdp.send("CSS.enable")
          const { root } = await cdp.send("DOM.getDocument")
          const { nodeId } = await cdp.send("DOM.querySelector", {
            nodeId: root.nodeId,
            selector: probeSelector,
          })
          const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId })
          expect(fonts, "the heading stack should render Latin in Newsreader").toContainEqual(
            expect.objectContaining({
              familyName: expect.stringMatching(/^Newsreader(?: \d+pt)?$/),
              isCustomFont: true,
              glyphCount: 1,
            }),
          )
          expect(before.length).toBeGreaterThan(0)
          expect(after, "heading text top after Newsreader").toEqual(before)
        } finally {
          newsreader.release()
          scripts.resolve()
        }
      })
    }
  }
}

test("a long recent pull remains readable when Geist fails to load", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 })
  await page.emulateMedia({ reducedMotion: "reduce" })
  await mockPulls(page, [77])
  await page.route(/\/fonts\/Geist(?:-latin)?\.woff2$/, (route) => route.fulfill({ status: 204 }))
  await page.goto("/?lang=en")
  const card = page.locator("#m-recent .pull")
  await expect(card.locator("b")).toHaveText("Canareggia Mandorla Ducat")
  await expect(card.locator("small")).toContainText("10 min ago")
  await expect(card.locator(".pull-value")).toBeVisible()
  expect(
    await card.evaluate((el) => {
      const name = el.querySelector<HTMLElement>("b")!
      const time = el.querySelector("small")!.getBoundingClientRect()
      const value = el.querySelector(".pull-value")!.getBoundingClientRect()
      return (
        name.scrollWidth <= name.clientWidth &&
        name.getBoundingClientRect().bottom <= time.top &&
        time.right <= value.left
      )
    }),
  ).toBe(true)
})

test("the mobile Profile tabs stay in place when the Japanese guest session resolves", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const scripts = Promise.withResolvers<void>()
  await page.route("**/_next/static/chunks/*.js", async (route) => {
    await scripts.promise
    await route.continue()
  })
  try {
    await page.goto("/profile?lang=ja", { waitUntil: "commit" })
    const tabs = page.locator(".profile .tabs")
    await expect(page.locator("#p-wallet .wallet-summary .sk")).toHaveCount(2)
    await expect(page.locator("#p-wallet .draw-cost-fee .sk")).toHaveCount(1)
    await expect(tabs).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    const before = await tabs.boundingBox()
    scripts.resolve()
    await expect(
      page.locator("#p-wallet").getByRole("button", { name: message("Sign in", "ja") }),
    ).toBeVisible()
    expect(await tabs.boundingBox()).toEqual(before)
  } finally {
    scripts.resolve()
  }
})

async function loadShifts(page: Page, path: string, viewport: { width: number; height: number }) {
  await page.setViewportSize(viewport)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("Network.enable")
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 150,
    downloadThroughput: (1.6 * 1024 * 1024) / 8,
    uploadThroughput: (750 * 1024) / 8,
  })
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 })
  await page.addInitScript(() => {
    const shifts: { value: number; sources: string[] }[] = []
    Object.assign(window, { __shifts: shifts })
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const shift = entry as PerformanceEntry & {
          value: number
          hadRecentInput: boolean
          sources?: { node?: Node | null }[]
        }
        if (!shift.hadRecentInput)
          shifts.push({
            value: shift.value,
            sources: (shift.sources ?? []).map((s) =>
              s.node instanceof Element
                ? `${s.node.tagName.toLowerCase()}#${s.node.id}.${s.node.className}`
                : String(s.node?.nodeName),
            ),
          })
      }
    }).observe({ type: "layout-shift", buffered: true })
  })
  await page.goto(path, { waitUntil: "networkidle" })
  // The session, the index and recent pulls have answered once these placeholders are gone.
  // The hidden row that a result copies keeps its placeholder, because only the copy reads the fee.
  await expect(page.locator("main .sk:not(#result-draw-cost-source .sk), dialog .sk")).toHaveCount(
    0,
  )
  await page.waitForTimeout(1500)
  const shifts = await page.evaluate(
    () => (window as unknown as { __shifts: { value: number; sources: string[] }[] }).__shifts,
  )
  await cdp.detach()
  return shifts
}

for (const [name, viewport] of [
  ["a phone", { width: 390, height: 844 }],
  ["a desktop", { width: 1440, height: 900 }],
] as const)
  for (const path of ["/", "/profile", "/?coin=62"])
    test(`${path} loads without layout shift on ${name}`, async ({ page }) => {
      const shifts = await loadShifts(page, path, viewport)
      const total = shifts.reduce((sum, shift) => sum + shift.value, 0)
      test.info().annotations.push({ type: "CLS", description: total.toFixed(4) })
      console.log(`CLS ${path} ${viewport.width}px: ${total.toFixed(4)}`)
      expect(shifts.filter((shift) => shift.value > 0.01)).toEqual([])
      expect(total).toBeLessThan(0.01)
    })

const designReview = process.env.DESIGN_REVIEW_URL
if (designReview) {
  test("the design-review ticker exposes its three pulls once and every card opens its coin", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(new URL("/?review=funded&lang=en", designReview).href)
    await expect(page.locator(".ticker")).toHaveAttribute("data-mode", "run")
    await expectTickerOnce(page, ["Korvia Owl", "Wrenford Dragon Rider", "Tiberra Laureate"])
    const box = (await page.locator(".ticker").boundingBox())!
    const repeat = page.locator('#m-recent > li[aria-hidden="true"]')
    const inView = async () => {
      for (let i = 0; i < (await repeat.count()); i++) {
        const r = await repeat.nth(i).boundingBox()
        if (r && r.x >= box.x && r.x + r.width <= box.x + box.width) return i
      }
      return -1
    }
    await expect.poll(inView, { timeout: 30_000, intervals: [100] }).toBeGreaterThanOrEqual(0)
    const target = repeat.nth(await inView())
    // Focus pauses the row so the click lands on a still card.
    await target.locator("button").focus()
    await page.waitForTimeout(150)
    const name = await target.locator(".pull-text b").innerText()
    await target.locator("button").click({ position: { x: 20, y: 26 } })
    await expect(page.getByRole("dialog", { name })).toBeVisible()
  })
  test("an inventory response during a press keeps the free draw clickable", async ({ page }) => {
    let release!: () => void
    const inventoryGate = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route(
      "**/api/v3/inventory?**",
      async (route) => {
        await inventoryGate
        await route.continue()
      },
      { times: 1 },
    )
    await page.goto(new URL("/?review=funded&lang=en", designReview).href)
    const draw = page.locator("#m-action").getByRole("button", { name: "Draw now" })
    await draw.hover()
    await page.mouse.down()
    release()
    await expect(page.locator("#m-left")).not.toHaveText("—")
    await page.mouse.up()
    await expect(page.getByRole("dialog", { name: "Simulated wallet approval" })).toBeVisible()
  })
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
    { width: 390, height: 700 },
  ]) {
    test(`isolated design review covers deposit, approval and replay at ${viewport.width}×${viewport.height}`, async ({
      page,
      context,
      browserName,
    }) => {
      await page.setViewportSize(viewport)
      if (browserName === "chromium") {
        await context.grantPermissions(["clipboard-read", "clipboard-write"], {
          origin: designReview,
        })
      }
      const foreignRequests: string[] = []
      page.on("request", (req) => {
        const url = new URL(req.url())
        if (url.protocol.startsWith("http") && url.origin !== new URL(designReview).origin)
          foreignRequests.push(url.hostname)
      })
      const visit = (state: string, route = "/") =>
        page.goto(new URL(route + "?lang=en&review=" + state, designReview).href)
      const sheet = page.locator("dialog[open]")
      await visit("empty")
      await expect(page.locator("#m-action button")).toHaveText("Draw now")
      await page.locator("#m-action button").click()
      await expect(sheet.getByRole("heading", { name: "Add SOL" })).toBeVisible()
      await visit("arrival")
      const copy = sheet.getByRole("button", { name: "Copy address" })
      const address = (await sheet.locator(".deposit-address code").textContent())!
      // Keyboard copy keeps focus on the button (WebKit does not focus a clicked button).
      await copy.focus()
      await page.keyboard.press("Enter")
      await expect(sheet.locator(".deposit-balance b")).toHaveText("0.0000 SOL")
      await expect(copy).toHaveAttribute("data-copied", "")
      await expect(copy).toBeFocused()
      expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("")
      if (browserName === "chromium")
        expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(address)
      await page.evaluate(() => {
        Object.defineProperty(navigator.clipboard, "writeText", {
          configurable: true,
          value: () => Promise.reject(new DOMException("Denied", "NotAllowedError")),
        })
      })
      await copy.click()
      await expect(sheet.locator(".deposit-copy-status").filter({ visible: true })).toHaveText(
        "Copy failed",
      )
      expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(address)
      await sheet.getByRole("button", { name: "Simulate +0.42 SOL" }).click()
      await sheet.getByRole("button", { name: "Check balance" }).click()
      await expect(sheet).toContainText("Balance increased by 0.42 SOL.")
      await visit("funded")
      const accountTrigger = page.locator(".account-trigger")
      const balance = page.locator("#account-balance")
      await accountTrigger.click()
      await expect(balance).toHaveText("0.4200 SOL")
      expect(await balance.evaluate((button) => button.scrollWidth <= button.clientWidth)).toBe(
        true,
      )
      await page.keyboard.press("Escape")
      await expect(sheet).toBeHidden()
      const draw = page.locator("#m-action > button")
      await expect(draw).toHaveText("Draw now")
      await expect(page.locator("#m-action")).toHaveAttribute("data-signatures", "0")
      await draw.scrollIntoViewIfNeeded()
      const pack = await page.locator("#m-stage").boundingBox()
      await draw.click()
      await expect(page.locator("#m-action")).toHaveAttribute("data-purchase-step", "wallet")
      await expect(draw).toHaveText("Draw now")
      await sheet.getByRole("button", { name: "Approve once", exact: true }).click()
      await expect(draw).toHaveText("Draw now")
      expect(await page.locator("#m-stage").boundingBox()).toEqual(pack)
      await expect(page.locator("#m-stage img")).toHaveAttribute("src", "/gacha/pack.webp")
      const opening = page.getByRole("dialog", { name: "Open your pack" })
      const ticket = (await opening.getAttribute("data-opening-id"))!
      await opening.getByRole("button", { name: "Skip" }).click()
      await expect(opening).toHaveCount(0)
      await expect(sheet.getByRole("heading", { name: "Theron Owl" })).toBeFocused()
      const proof = sheet.locator(".proof summary")
      await proof.focus()
      await page.keyboard.press("Enter")
      await expect(sheet.locator("details.proof")).toHaveAttribute("open", "")
      await page.keyboard.press("Space")
      await expect(sheet.locator("details.proof")).not.toHaveAttribute("open", "")
      const receipt = sheet
        .locator(".facts dt")
        .filter({ hasText: /^Receipt$/ })
        .locator("+ dd a")
      const receiptURL = await receipt.getAttribute("href")
      expect(receiptURL).toContain(ticket)
      await sheet.getByRole("button", { name: "Close" }).click()
      await expectIdlePack(page)
      await page.reload()
      await expectIdlePack(page)
      await page.locator("#main-navigation").getByRole("link", { name: "Market" }).click()
      await expect(page).toHaveURL(/\/market(?:\?|$)/)
      await page.locator("header .brand").click()
      await expectIdlePack(page)
      await visit("result")
      await sheet.getByRole("button", { name: "Draw again", exact: true }).click()
      await expect(page.getByRole("dialog", { name: "Simulated wallet approval" })).toBeVisible()
      await expect(sheet).toHaveCount(1)
      await visit("long")
      await accountTrigger.click()
      await expect(balance).toHaveText("0.0915 SOL")
      await page.keyboard.press("Escape")
      expect(foreignRequests).toEqual([])
    })
  }
}

test("Recent pulls reports its own failure while the prize pool is still loading", async ({
  page,
}) => {
  await page.route("**/api/v3/inventory?*", () => {})
  await page.route("**/api/v3/events?*", (route) => route.fulfill({ status: 503, body: "" }))
  await page.goto("/?lang=en", { waitUntil: "domcontentloaded" })
  await expect(page.locator("#m-recent")).toContainText("Recent pulls unavailable.")
  await expect(page.locator("#m-action button")).toBeEnabled()
})
