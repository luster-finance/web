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
  const menu = page.getByRole("button", { name: "Menu", exact: true })
  if (await menu.isVisible()) await menu.click()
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
  await expect(page.getByText("Expected", { exact: true })).toBeVisible()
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
  await coin.getByRole("link", { name: "Sign in to draw" }).click()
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
  await expect(coin.getByRole("link", { name: "Sign in to draw" })).toBeVisible()
  await page.goto("/pay")
  await expect(page.getByRole("dialog", { name: "Pay with a token" })).toBeVisible()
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
              pool: { pending: 0, availableSerials },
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
  const filter = page.getByRole("button", { name: "Filters", exact: true })
  await filter.click()
  await expect(filter).toHaveAttribute("aria-expanded", "true")
  await page.locator('select[data-market-filter="metal"]').selectOption("Gold")
  for (const coin of await page.locator(".prize:visible").all())
    await expect(coin).toHaveAttribute("data-metal", "Gold")
  await page.locator('select[data-market-filter="metal"]').selectOption("")
  await filter.click()
  const sort = page.getByRole("button", { name: "Sort", exact: true })
  await sort.click()
  await expect(sort).toHaveAttribute("aria-expanded", "true")
  await page.locator("#market-sort").selectOption("serial")
  await expect(page.locator(".prize:visible").first()).toHaveAttribute("data-serial", "7")
  await sort.click()
  ageMs = 600_000
  await page.reload()
  await expect(page.locator("#market-fresh")).toContainText("Index delayed, read 10 min ago")
  await expect(page.locator('[data-serial="7"]')).toContainText("Last indexed odds: 1/3")
  expect(refreshPosts).toEqual([])
  running = true
  await page.reload()
  await expect(page.locator('[data-serial="7"]')).toContainText("Last indexed odds: 1/3")
  availableSerials = [29, 41]
  running = false
  ageMs = 0
  await page.clock.fastForward(10_000)
  await expect(page.locator('[data-serial="7"]')).toContainText("Drawn")
  await expect(page.locator('[data-serial="29"]')).toContainText("Draw odds: 1/2")
  await expect(page.locator("#market-fresh")).toContainText("Updated")
  expect(refreshPosts).toEqual([])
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
  const gold = page.locator('select[data-market-filter="metal"] option[value="Gold"]')
  await expect(gold).toHaveText("金")
  if (await page.locator("#menu-toggle").isVisible()) await page.locator("#menu-toggle").click()
  await settings.click()
  await page.getByRole("button", { name: "English" }).click()
  await expect(gold).toHaveText("Gold")
  await expect(page.locator('select[data-market-filter="metal"] option[value=""]')).toHaveText(
    "All coins",
  )
  await page.keyboard.press("Escape")
  if ((await page.locator("#menu-toggle").getAttribute("aria-expanded")) === "true")
    await page.locator("#menu-toggle").click()
  await page.getByRole("link", { name: "Sign in to draw" }).click()
  await expect(page).toHaveURL(/\/\?lang=en#m-action$/)
  await expect(page.locator("html")).toHaveAttribute("lang", "en")
  const guide = page.getByRole("dialog", { name: "How Luster works" })
  await guide.getByRole("button", { name: "Next" }).click()
  await expect(guide.getByRole("heading")).toHaveText(
    "Add your own SOL, then draw. Randomness picks your coin.",
  )
  await guide.getByRole("button", { name: "Next" }).click()
  await expect(guide.getByRole("button", { name: "Draw Free" })).toBeVisible()
})

for (const reason of ["sold out", "insufficient funds"]) {
  test(`a failed reservation reports ${reason} without submitting again`, async ({ page }) => {
    const wallet = Keypair.generate()
    await injectWallet(page, wallet)
    const key = ["luster-v3", poolAddress.toBase58(), wallet.publicKey.toBase58()].join(":")
    await page.addInitScript(
      ({ key, sig }) => {
        if (!localStorage.getItem(key))
          localStorage.setItem(
            key,
            JSON.stringify({
              intent: {
                requestId: "71".repeat(16),
                at: Date.now(),
                requestSig: sig,
                requestExpiry: 1,
              },
              draws: [],
            }),
          )
      },
      { key, sig: recordedDraw.requestSig },
    )
    const err =
      reason === "sold out"
        ? { InstructionError: [0, { Custom: 6000 }] }
        : "InsufficientFundsForFee"
    const methods: string[] = []
    await page.route("https://api.devnet.solana.com/**", async (route) => {
      const { id, method } = route.request().postDataJSON()
      methods.push(method)
      const context = { slot: 8 }
      const results: Record<string, unknown> = {
        getGenesisHash: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
        getBalance: { context, value: 1_000_000 },
        getAccountInfo: { context, value: null },
        getSignatureStatuses: {
          context,
          value: [{ slot: 8, confirmations: null, err, confirmationStatus: "finalized" }],
        },
        getTransaction: {
          slot: 8,
          transaction: {
            signatures: [recordedDraw.requestSig],
            message: {
              header: {
                numRequiredSignatures: 1,
                numReadonlySignedAccounts: 0,
                numReadonlyUnsignedAccounts: 0,
              },
              accountKeys: [wallet.publicKey.toBase58()],
              recentBlockhash: poolAddress.toBase58(),
              instructions: [],
            },
          },
          meta: {
            err,
            fee: 5000,
            preBalances: [1000000],
            postBalances: [995000],
            logMessages: reason === "sold out" ? ["Program log: Error Code: SoldOut."] : [],
          },
        },
      }
      await route.fulfill({ json: { jsonrpc: "2.0", id, result: results[method] } })
    })
    await page.goto("/?signer=injected&lang=en")
    await page.locator(".account button").click()
    const notice = page.locator("#m-action .notice")
    await expect(notice).toContainText(
      reason === "sold out"
        ? "All 100 coins have been drawn."
        : "Add about 0.01 Devnet SOL for fees.",
    )
    expect(methods).toContain("getTransaction")
    expect(methods).not.toContain("sendTransaction")
    const record = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), key)
    if (reason === "sold out") {
      expect(record.intent).toBeUndefined()
      await expectIdlePack(page)
    } else {
      expect(record.intent.requestSig).toBe(recordedDraw.requestSig)
      await notice.getByRole("button", { name: "Add SOL" }).click()
      await expect(page.getByRole("dialog", { name: "Add SOL" })).toBeVisible()
    }
  })
}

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
  await expect(page.locator("#m-action button").first()).toHaveText("Draw again Free")
  await expectIdlePack(page)
  await page.goto("/profile?lang=en&signer=injected")
  await page.locator(".account button").click()
  await page.getByText("Pulls", { exact: true }).click()
  await page.locator("#p-pulls").getByRole("button", { name: recordedDraw.name }).click()
  const result = page.getByRole("dialog", { name: "Draw result" })
  await result.locator(".proof summary").click()
  await expect(result.locator(".checks")).toContainText(
    `Received by your wallet ${recipient.slice(0, 4)}…${recipient.slice(-4)}`,
  )
  await expect(
    result
      .locator(".facts dt")
      .filter({ hasText: /^Receipt$/ })
      .locator("+ dd a"),
  ).toHaveAttribute("href", new RegExp(recordedDraw.receipt))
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

const designReview = process.env.DESIGN_REVIEW_URL
if (designReview) {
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
    const draw = page.locator("#m-action").getByRole("button", { name: "Draw Free" })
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
      await expect(page.locator("#m-action button")).toHaveText("Add SOL to draw")
      await visit("arrival")
      const copy = sheet.getByRole("button", { name: "Copy address" })
      const address = await copy.locator("code").innerText()
      await copy.click()
      await expect(sheet).toContainText("Waiting for SOL")
      await expect(sheet).toContainText("✓")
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
      await expect(copy).toContainText("Select and copy the address")
      expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(address)
      await sheet.getByRole("button", { name: "Simulate +0.42 SOL" }).click()
      await expect(sheet).toContainText("0.42 SOL arrived", { timeout: 15000 })
      await visit("funded")
      const balance = page.locator(".account .fund-button")
      await expect(balance).toHaveText("0.42 SOL +")
      expect(await balance.evaluate((button) => button.scrollWidth <= button.clientWidth)).toBe(
        true,
      )
      await expect(page.locator("#m-action")).not.toContainText("SOL")
      await page.locator("#m-action").getByRole("button", { name: "Draw Free" }).click()
      await sheet.getByRole("button", { name: "Approve", exact: true }).click()
      await expect(sheet.locator('[data-beat="sealed"]')).toBeVisible()
      if (viewport.height === 700) await page.reload()
      const movie = sheet.locator(".opening-video")
      await expect(movie).toBeVisible()
      await expect(movie).toHaveJSProperty("controls", false)
      await expect
        .poll(() => movie.evaluate((node: HTMLVideoElement) => node.currentTime))
        .toBeGreaterThan(0)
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
      expect(receiptURL).toContain(recordedDraw.receipt)
      await sheet.getByRole("button", { name: "Close" }).click()
      await expectIdlePack(page)
      await page.reload()
      await expectIdlePack(page)
      const menu = page.locator("#menu-toggle")
      if (await menu.isVisible()) await menu.click()
      await page.locator("#main-navigation").getByRole("link", { name: "Market" }).click()
      await expect(page).toHaveURL(/\/market(?:\?|$)/)
      await page.locator("header .brand").click()
      await expectIdlePack(page)
      if (await menu.isVisible()) await menu.click()
      await page.locator("#main-navigation").getByRole("link", { name: "Profile" }).click()
      await page.getByText("Pulls", { exact: true }).click()
      const pulls = page.locator("#p-pulls .rows li")
      await expect(pulls).toHaveCount(1)
      await pulls.getByRole("button", { name: recordedDraw.name }).click()
      await sheet.locator(".proof summary").click()
      await expect(receipt).toBeVisible()
      await expect(receipt).toHaveAttribute("href", receiptURL!)
      await visit("result")
      await sheet.getByRole("button", { name: "Draw again Free" }).click()
      await expect(sheet).toContainText("Simulated wallet approval")
      await visit("ticket")
      await expect(sheet.locator(".pay-amount")).toBeVisible()
      expect(foreignRequests).toEqual([])
    })
  }
}
