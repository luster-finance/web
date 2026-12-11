import { expect, test, type Page } from "@playwright/test"
import { Keypair } from "@solana/web3.js"

import { poolAddress } from "../src/contracts/inventory-draw"
import { recordedDraw } from "../src/gacha/recorded-draw"
import { injectWallet } from "./wallet"

const ORIGIN = "https://testnet.luster.finance"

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
    "/pay": "/?pay=1",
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
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found")
})

test("public metadata, images and uncached payment responses share one origin", async ({
  request,
}) => {
  const metadata = await request.get("/inventory/v3/01.json")
  expect(metadata.ok()).toBe(true)
  expect(await metadata.json()).toMatchObject({ name: "Theron Owl #01" })
  const image = await request.get("/inventory/v3/images/owl.webp")
  expect(image.headers()["content-type"]).toContain("image/webp")
  const config = await request.get("/api/pay/config")
  expect(await config.json()).toMatchObject({
    tokens: expect.arrayContaining([expect.objectContaining({ id: "sol" })]),
  })
  expect(config.headers()["cache-control"]).toBe("no-store")
  const bad = await request.post("/api/pay/quote", { data: "{" })
  expect(bad.status()).toBe(400)
  expect(await bad.json()).toMatchObject({ code: "bad_request" })
  const postedPage = await request.post("/missing")
  expect(postedPage.status()).toBe(405)
  expect(await postedPage.text()).toBe("")
  const trailingPage = await request.get("/profile/", { maxRedirects: 0 })
  expect(trailingPage.status()).toBe(200)
  for (const path of ["/api/", "/api/pay/config/"]) {
    const missing = await request.get(path, { maxRedirects: 0 })
    expect(missing.status()).toBe(404)
    expect(await missing.json()).toEqual({ error: "Not found" })
  }
  const wrongMethod = await request.get("/api/pay/quote")
  expect(wrongMethod.status()).toBe(404)
  expect(await wrongMethod.json()).toEqual({ error: "Not found" })
})

test("Market shows the prize pool, the odds, one draw action and the token ticket", async ({
  page,
  request,
}) => {
  await page
    .context()
    .addCookies([{ name: "luster_currency", value: "JPY", url: (await request.get("/")).url() }])
  await page.goto("/?signer=injected")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Demo Edition")
  await expect(page.getByRole("button", { name: "Sign in to draw" })).toBeVisible()
  await expect(page.getByRole("heading", { name: "Prize pool" })).toBeVisible()
  await expect(page.locator(".odds summary")).toBeVisible()
  await expect(page.getByText("expected per draw")).toBeVisible()
  await expect(page.locator(".prize[data-design]")).toHaveCount(100)

  await page.locator('.prize[data-serial="10"]').click()
  const coin = page.locator("#coin-page")
  await expect(page).toHaveURL(/\/coins\/10/)
  await expect(coin.getByRole("heading", { level: 1 })).toHaveText(/Owl #10$/)
  const chart = coin.getByRole("figure")
  await expect(chart).toHaveAttribute("aria-label", /Price history, 30D: latest ¥[\d,]+/)
  await expect(chart).toContainText("Demo data, not real sales")
  await expect(chart).toContainText("Gacha value ¥300")
  await chart.getByRole("button", { name: "7D", exact: true }).click()
  await expect(chart).toHaveAttribute("aria-label", /Price history, 7D:/)
  await expect(coin.getByRole("tab")).toHaveText(["Details", "Proof", "Activity"])
  await coin.getByRole("tab", { name: "Proof" }).click()
  await expect(coin.getByRole("tabpanel")).toContainText("Prize pool")
  await coin.getByRole("link", { name: "Draw one coin · Free" }).click()
  const guide = page.getByRole("dialog", { name: "How Luster works" })
  await expect(guide).toBeVisible()
  await guide.getByRole("button", { name: "Close" }).click()
  await expect(page.getByRole("switch")).toBeChecked()

  // The yen ticket paid with any Solana token stays inside the draw flow.
  await page.getByRole("switch").uncheck()
  await page.getByRole("button", { name: "Pay ¥500 with a token" }).click()
  const pay = page.getByRole("dialog", { name: "Pay with a token" })
  await expect(pay.locator("input[value=sol]")).toBeChecked()
  await pay.locator("input[value=bonk]").check({ force: true })
  await expect(pay.locator("input[value=bonk]")).toBeChecked()
  // Closing and reopening shows the same payment controller, not a second one.
  await page.keyboard.press("Escape")
  await page.getByRole("button", { name: "Pay ¥500 with a token" }).click()
  await expect(pay.locator("input[value=bonk]")).toBeChecked()

  const inventory = await request.get("/api/v3/inventory?limit=1")
  expect(inventory.status()).toBe(200)
  expect(await inventory.json()).toMatchObject({ edition: "V3", counts: { size: 100 }, limit: 1 })
})

test("deep links open the coin sheet and the token ticket on Market", async ({ page }) => {
  await page.goto("/coins/12")
  await expect(page).toHaveURL(/\/coins\/12$/)
  const coin = page.locator("#coin-page")
  await expect(coin.getByRole("heading", { level: 1 })).toHaveText(/Laureate #12/)
  await expect(coin.getByRole("link", { name: "Draw one coin · Free" })).toBeVisible()
  await page.goto("/pay")
  await expect(page.getByRole("dialog", { name: "Pay with a token" })).toBeVisible()
})

test("Market shows the actual pool odds on available coins", async ({ page }) => {
  let ageMs = 0
  let missing = false
  await page.route("**/api/v3/inventory?**", (route) =>
    missing
      ? route.fulfill({ status: 503, json: { error: "Unavailable" } })
      : route.fulfill({
          json: {
            index: {
              indexedAt: Date.now() - ageMs,
              ageMs,
              running: true,
              pool: { pending: 0, availableSerials: [7, 29, 41] },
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
  ageMs = 600_000
  await page.reload()
  await expect(page.locator("#market-fresh")).toContainText("Index delayed, read 10 min ago")
  await expect(page.locator('[data-serial="7"]')).toContainText("Last indexed odds: 1/3")
  missing = true
  await page.reload()
  await expect(page.locator("#market-fresh")).toContainText("Pool unavailable")
  await expect(page.locator(".prizes")).not.toContainText("1/3")
})

test("changing Market to English keeps the free draw and its guide in English", async ({
  page,
}) => {
  let allowScripts!: () => void
  const paused = new Promise<void>((resolve) => {
    allowScripts = resolve
  })
  await page.route("**/*.js*", async (route) => {
    await paused
    await route.continue()
  })
  const settings = page.locator(".pref-trigger")
  try {
    await page.goto("/market?lang=ja", { waitUntil: "commit" })
    await expect(settings).toBeDisabled()
  } finally {
    allowScripts()
  }
  await expect(settings).toBeEnabled()
  await settings.click()
  await page.getByRole("button", { name: "English" }).click()
  await page.keyboard.press("Escape")
  await page.getByRole("link", { name: "Draw one coin · Free" }).click()
  await expect(page).toHaveURL(/\/\?lang=en#m-action$/)
  await expect(page.locator("html")).toHaveAttribute("lang", "en")
  const guide = page.getByRole("dialog", { name: "How Luster works" })
  await guide.getByRole("button", { name: "Next" }).click()
  await expect(guide.getByRole("heading")).toHaveText(
    "Add your own SOL, then draw. Randomness picks your coin.",
  )
  await guide.getByRole("button", { name: "Next" }).click()
  await expect(guide.getByRole("button", { name: "Draw one coin · Free" })).toBeVisible()
})

test("a restored draw records the recipient even after the coin changes hands", async ({
  page,
}) => {
  const wallet = Keypair.generate()
  const recipient = wallet.publicKey.toBase58()
  const holder = Keypair.generate().publicKey.toBase58()
  const pool = poolAddress.toBase58()
  await injectWallet(page, wallet)
  await page.addInitScript(
    ({ key, history }) => {
      localStorage.setItem(key, JSON.stringify({ draws: [history] }))
    },
    {
      key: ["luster-v3", pool, recipient].join(":"),
      history: { ...recordedDraw, owner: recipient, indexedSlot: recordedDraw.indexed.slot },
    },
  )
  await page.route("**/api/v3/assets/10", (route) =>
    route.fulfill({
      json: {
        pool,
        index: { indexedAt: Date.now() },
        asset: {
          serial: 10,
          id: recordedDraw.asset,
          indexed: true,
          minted: true,
          inEscrow: false,
          owner: holder,
        },
        history: [],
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
  await expect(page.locator("#m-action .notice")).toContainText(
    "You received Korvia Owl #10 in this draw.",
  )
  await page.getByRole("button", { name: "Details", exact: true }).click()
  await page.locator(".result-card .proof summary").click()
  await expect(page.locator(".result-card .checks")).toContainText("Received by your wallet")
  await page
    .getByRole("dialog", { name: "Your coin" })
    .getByRole("button", { name: "Close" })
    .click()
  await page.getByRole("button", { name: "Details", exact: true }).click()
  await expect(page.getByRole("dialog", { name: "Your coin" }).getByRole("heading")).toHaveText(
    recordedDraw.name,
  )
  await page.goto("/coins/10?lang=en")
  await page.getByRole("tab", { name: "Proof" }).click()
  await expect(page.getByRole("tabpanel").locator("a").first()).toHaveAttribute(
    "href",
    new RegExp(holder),
  )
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
    await expect(page.locator(".prize[data-design] img[width][height]")).toHaveCount(100)
  } finally {
    await context.close()
  }
})

// Layout shifts while a page loads on a slow phone-class connection and CPU. Shifts caused by input are excluded,
// as in Core Web Vitals.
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
  await expect(page.locator("main .sk, dialog .sk")).toHaveCount(0)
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
