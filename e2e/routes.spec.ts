import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"

import { expect, test } from "@playwright/test"
import { Keypair } from "@solana/web3.js"

import { assetAddress, poolAddress } from "../src/contracts/inventory-draw"
import { indexedCoin } from "./indexed-coin"
import { loadShifts } from "./shifts.ts"
import { injectWallet } from "./wallet"

const ORIGIN = "https://testnet.luster.finance"

test("the site is Market and Profile, and retired addresses redirect to them", async ({
  page,
  request,
}) => {
  const moved = {
    "/draw": "/",
    "/coins": "/",
    "/activity": "/",
    "/shop": "/",
    "/shop/owl?series=owl": "/",
    "/demo": "/",
    "/pay": "/?pay=1",
    "/portfolio": "/profile",
    "/coins/07": "/?coin=07",
    "/draw?signer=injected": "/?signer=injected",
  }
  for (const [from, to] of Object.entries(moved)) {
    const response = await request.get(from, { maxRedirects: 0 })
    expect(response.status(), from).toBe(301)
    expect(response.headers().location, from).toBe(to)
  }
  const sitemap = await (await request.get("/sitemap.xml")).text()
  expect(sitemap.match(/<loc>[^<]+<\/loc>/g)).toEqual([
    ...["/", "/profile"].flatMap((path) =>
      ["en", "ja", "zh-CN", "ko"].map((lang) => `<loc>${ORIGIN}${path}?lang=${lang}</loc>`),
    ),
  ])
  await page.goto("/")
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link")).toHaveText([
    "Market",
    "Profile",
  ])
  await page.goto("/missing")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found")
})

test("public metadata, images and uncached payment responses share one origin", async ({
  request,
}) => {
  const metadata = await request.get("/inventory/01.json")
  expect(metadata.ok()).toBe(true)
  expect(await metadata.json()).toMatchObject({ name: "Theron Owl #01" })
  const image = await request.get("/inventory/images/owl.webp")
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

test("issued and current inventory URLs return the committed metadata and images", async ({
  request,
}) => {
  const archive = "assets/published-inventory.tar.gz"
  const published = execFileSync("tar", ["-tzf", archive], { encoding: "utf8" })
    .split("\n")
    .filter((path) => /\.(json|webp)$/.test(path))
  expect(published).toHaveLength(112)
  const rows = readFileSync("docs/inventory-metadata.csv", "utf8").trim().split("\n").slice(1)
  const hashes = new Map(
    rows.map((row) => {
      const [serial, , issued, , current] = row.split(",")
      return [Number(serial), { issued, current }]
    }),
  )
  expect(hashes.size).toBe(100)
  for (const old of published) {
    const name = old.split("/").slice(2).join("/")
    for (const [key, path] of [
      ["issued", old],
      ["current", "inventory/" + name],
    ] as const) {
      const response = await request.get("/" + path)
      expect(response.status(), path).toBe(200)
      expect(response.headers()["content-type"], path).toContain(
        name.endsWith(".json") ? "application/json" : "image/webp",
      )
      const serial = Number(name.replace(/\.json$/, ""))
      const hash = hashes.get(serial)?.[key]
      const bytes = await response.body()
      if (hash) expect(createHash("sha256").update(bytes).digest("hex"), path).toBe(hash)
      else {
        const expected =
          key === "issued"
            ? execFileSync("tar", ["-xOzf", archive, old])
            : readFileSync("public/" + path)
        expect(bytes.equals(expected), path).toBe(true)
      }
    }
  }
})

test("the prize pool opens each Owl as its own coin", async ({ page }) => {
  await indexedCoin(page)
  await page.route("**/api/inventory?*", (route) =>
    route.fulfill({
      json: {
        index: {
          indexedAt: Date.now(),
          indexedSlot: 123,
          ageMs: 0,
          pool: { availableSerials: [1], pending: 0 },
        },
      },
    }),
  )
  const cases = [
    { serial: 1, name: "Theron Owl", status: "In the pool" },
    { serial: 2, name: "Myrsa Owl", status: "Held by" },
  ]
  const owner = Keypair.generate().publicKey.toBase58()
  await page.route("**/api/assets/2", (route) =>
    route.fulfill({
      json: {
        index: { indexedAt: Date.now(), indexedSlot: 123, ageMs: 0, pool: null },
        pool: poolAddress.toBase58(),
        asset: { id: assetAddress(2).toBase58(), serial: 2, minted: true, inEscrow: false, owner },
        history: [],
      },
    }),
  )
  const coin = page.getByRole("dialog")
  const verifyCoin = async ({ serial, name, status }: (typeof cases)[number]) => {
    await expect(coin.getByRole("heading", { level: 2 })).toHaveText(name, { timeout: 5_000 })
    await expect(coin).toHaveAccessibleName(name)
    await expect(coin.getByRole("button", { name: /^(?:Coin )?\d+$/ })).toHaveCount(0)
    await expect(coin.locator(".chip-status")).toContainText(status)
    const draw = coin.getByRole("button", { name: "Draw for a chance" })
    if (serial === 1) await expect(draw).toBeEnabled()
    else await expect(draw).toHaveCount(0)
    await coin.getByRole("tab", { name: "Proof" }).click()
    const proof = coin
      .getByRole("tabpanel")
      .locator("dl > div")
      .filter({ hasText: /^Asset/ })
    await expect(proof.getByRole("link")).toHaveAttribute(
      "href",
      new RegExp(`/address/${assetAddress(serial).toBase58()}(?:\\?|$)`),
    )
  }

  for (const item of cases) {
    await page.goto(`/?coin=0${item.serial}`)
    await verifyCoin(item)
  }
  await page.goto("/")
  for (const item of cases) {
    const link = page.getByRole("link", { name: new RegExp(item.name) })
    await expect(link).toHaveAttribute("href", `/?coin=0${item.serial}`)
    await expect(link).toContainText(item.serial === 1 ? "In the pool" : "Drawn")
    await link.click()
    await expect(page).toHaveURL(new RegExp(`[?&]coin=0${item.serial}$`))
    await verifyCoin(item)
    await page.goBack()
    await expect(coin).toBeHidden()
    await expect(page).toHaveURL("/")
  }
})

test("Market shows the prize pool, the odds, one draw action and the token ticket", async ({
  page,
  request,
}) => {
  await page
    .context()
    .addCookies([{ name: "luster_currency", value: "JPY", url: (await request.get("/")).url() }])
  await page.goto("/?signer=injected")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Coin gacha")
  await expect(page.getByRole("button", { name: "Sign in to draw" })).toBeVisible()
  await expect(page.getByRole("heading", { name: "Prize pool" })).toBeVisible()
  await expect(page.getByRole("heading", { name: "Drop rates" })).toBeVisible()
  await expect(page.getByText("expected per draw")).toBeVisible()
  await expect(page.locator(".prize[data-serial]")).toHaveCount(100)

  // A coin opens as a sheet, not a page.
  await indexedCoin(page)
  const assetRequest = page.waitForResponse((r) =>
    new URL(r.url()).pathname.startsWith("/api/assets/"),
  )
  await page.getByRole("link", { name: /Theron Owl/ }).click()
  const coin = page.getByRole("dialog", { name: "Theron Owl" })
  // The detail: value, one action, a price chart with ranges, and the rest behind tabs.
  await expect(coin.getByRole("heading", { level: 2 })).toHaveText("Theron Owl")
  const chart = coin.getByRole("figure")
  await expect(chart).toHaveAttribute("aria-label", /Price history, 30D: latest ¥[\d,]+/)
  await expect(chart).toContainText("Demo data, not real sales")
  await expect(chart).toContainText("Gacha value ¥300")
  await chart.getByRole("button", { name: "7D", exact: true }).click()
  await expect(chart).toHaveAttribute("aria-label", /Price history, 7D:/)
  await expect(coin.getByRole("tab")).toHaveText(["Details", "Proof", "Activity"])
  await coin.getByRole("tab", { name: "Proof" }).click()
  if ((await assetRequest).status() === 503)
    await expect(
      coin.getByRole("tabpanel").getByRole("button", { name: "Try again" }),
    ).toBeVisible()
  else await expect(coin.getByRole("tabpanel")).toContainText("Prize pool")
  await page.keyboard.press("Escape")
  await expect(coin).toBeHidden()

  // The yen ticket paid with any Solana token stays inside the draw flow.
  await page.getByText("Any Solana token").click()
  await page.getByRole("button", { name: "Pay ¥500 with a token" }).click()
  const pay = page.getByRole("dialog", { name: "Pay with a token" })
  await expect(pay.locator("input[value=sol]")).toBeChecked()
  await pay.locator("input[value=bonk]").check({ force: true })
  await expect(pay.locator("input[value=bonk]")).toBeChecked()
  // Closing and reopening shows the same payment controller, not a second one.
  await page.keyboard.press("Escape")
  await page.getByRole("button", { name: "Pay ¥500 with a token" }).click()
  await expect(pay.locator("input[value=bonk]")).toBeChecked()

  const inventory = await request.get("/api/inventory?limit=1")
  if (inventory.status() === 503)
    expect(await inventory.json()).toMatchObject({
      code: "unavailable",
      index: { indexedAt: null, lastError: expect.any(String) },
    })
  else {
    expect(inventory.status()).toBe(200)
    expect(await inventory.json()).toMatchObject({
      edition: "Demo",
      counts: { size: 100 },
      limit: 1,
    })
  }
})

test("a cold or stale index stays read-only on Market and shows the next successful snapshot", async ({
  page,
}) => {
  const writes: string[] = []
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/refresh")
      writes.push(request.url())
  })
  await page.clock.install()
  const indexedAt = Date.now() - 600_000
  const error = "RPC rate limit (429); RPC HTTP 403"
  const pool = { availableSerials: [1, 2], pending: 0 }
  const samples = [
    { indexedAt: null, ageMs: null, lastError: error, lastErrorAt: Date.now(), pool: null },
    { indexedAt, ageMs: 600_000, lastError: error, lastErrorAt: Date.now(), pool },
    {
      indexedAt: Date.now(),
      ageMs: 1000,
      lastError: null,
      pool: { ...pool, availableSerials: [2] },
    },
  ]
  let index = samples[0]
  await page.route("**/api/inventory?**", (route) =>
    index.indexedAt
      ? route.fulfill({ json: { index } })
      : route.fulfill({
          status: 503,
          json: { code: "unavailable", error: "The index has no successful snapshot yet.", index },
        }),
  )
  await page.goto("/")
  await expect(page.locator("#m-fresh")).toContainText("Index unavailable")
  await expect(page.locator("#m-left")).toHaveText("Pool not read yet")
  index = samples[1]
  await page.getByRole("button", { name: "Retry", exact: true }).click()
  await expect(page.locator("#m-fresh")).toHaveText("Last indexed 10 min ago")
  await expect(page.locator("#m-left")).toHaveText("2 of 100 coins left")
  index = samples[2]
  await page.reload()
  await expect(page.locator("#m-fresh")).toHaveText("Updated 1s ago")
  await expect(page.locator("#m-left")).toHaveText("1 of 100 coins left")
  await page.clock.fastForward(300_000)
  await expect(page.locator("#m-fresh")).toHaveText("Last indexed 5 min ago")
  await page.locator(".pref-trigger").click()
  await page.locator('#pref-panel [lang="ja"]').click()
  await expect(page.locator("#m-fresh")).toHaveText("最終取得：5分前")
  expect(writes).toEqual([])
})

test("coin Proof retries a cold 503 with a read and displays the recovered holder", async ({
  page,
}) => {
  const pool = "EUr22n9XtnfKPqJoZCQNj4W1fLQ3TEY5QHpWQ3t9svsr"
  let failed = true
  const methods: string[] = []
  await page.route("**/api/assets/12", (route) => {
    methods.push(route.request().method())
    return failed
      ? route.fulfill({
          status: 503,
          json: {
            code: "unavailable",
            error: "The index has no successful snapshot yet.",
            index: { indexedAt: null, lastError: "RPC HTTP 403" },
          },
        })
      : route.fulfill({
          json: {
            pool,
            index: { indexedAt: Date.now(), indexedSlot: 123, ageMs: 0 },
            asset: { serial: 12, owner: pool, inEscrow: true, minted: true },
            history: [],
          },
        })
  })
  await page.goto("/?coin=12")
  const dialog = page.getByRole("dialog", { name: "Castorin Laureate" })
  await dialog.getByRole("tab", { name: "Proof" }).click()
  await expect(dialog.getByRole("tabpanel")).toContainText(
    "The index has no successful snapshot yet.",
  )
  await expect(dialog.getByRole("figure")).toHaveCount(0)
  await expect(dialog.getByRole("button", { name: "Try again" })).toHaveCount(1)
  failed = false
  await dialog.getByRole("button", { name: "Try again" }).click()
  await expect(dialog.getByRole("tabpanel")).toContainText("Prize pool")
  await expect(dialog.locator(".chip-status")).toContainText("In the pool")
  expect(methods).toEqual(["GET", "GET"])
})

test("without an indexer the site reads the D1 index and offers no live feed or trading", async ({
  page,
  request,
}) => {
  const { index } = await (await request.get("/api/inventory?limit=1")).json()
  test.skip(!!index.live, "this deployment is configured with an indexer")
  for (const path of ["/api/live/stream", "/api/market/overview", "/api/market/coins/1"]) {
    const response = await request.get(path)
    expect(response.status(), path).toBe(404)
    expect(await response.json()).toMatchObject({ code: "disabled" })
  }
  const requests: string[] = []
  page.on("request", (r) => requests.push(new URL(r.url()).pathname))
  await indexedCoin(page)
  await page.goto("/?coin=62")
  const coin = page.getByRole("dialog", { name: "Dragon Rider" })
  await expect(coin.locator(".coin-actions .sk")).toHaveCount(0)
  await expect(coin.getByRole("figure")).toContainText("Demo data, not real sales")
  await expect(coin.getByRole("tab")).toHaveText(["Details", "Proof", "Activity"])
  await expect(page.locator(".prize-floor")).toHaveCount(0)
  await page.goto("/profile")
  await expect(page.locator(".profile .tabs label:visible")).toHaveText(["Coins", "Pulls"])
  expect(requests.filter((p) => p.startsWith("/api/live") || p.startsWith("/api/market"))).toEqual(
    [],
  )
})

test("a stale D1 snapshot remains browsable without posting a refresh", async ({ page }) => {
  await indexedCoin(page)
  const writes: string[] = []
  await page.route("**/api/refresh*", (route) => {
    writes.push(route.request().method())
    return route.fulfill({ status: 502, json: { error: "RPC unavailable" } })
  })
  await page.route("**/api/inventory?*", async (route) => {
    const data = await (await route.fetch()).json()
    await route.fulfill({
      json: {
        ...data,
        index: {
          ...data.index,
          live: null,
          running: false,
          refreshing: false,
          indexedAt: Date.now() - 600_000,
          ageMs: 600_000,
          indexedSlot: 42,
          pool: { availableSerials: [1, 2], pending: 0 },
        },
      },
    })
  })
  await page.goto("/?lang=en")
  await expect(page.locator("#m-left")).toHaveText("2 of 100 coins left")
  await expect(page.locator("#m-fresh")).toContainText("10 min ago")
  await page.getByRole("link", { name: /Theron Owl/ }).click()
  await expect(page.getByRole("dialog").getByRole("figure")).toBeVisible()
  expect(writes).toEqual([])
})

test("the activity tab translates mint and transfer destinations in all languages", async ({
  page,
}) => {
  const wallet = assetAddress(1).toBase58()
  const short = wallet.slice(0, 4) + "…" + wallet.slice(-4)
  const events = ["create", "transfer"].flatMap((kind) =>
    [poolAddress.toBase58(), wallet].map((to) => ({
      kind,
      to,
      from: null,
      signature: wallet,
      slot: 42,
      blockTime: 1700000000,
    })),
  )
  await indexedCoin(page, events)
  for (const [locale, expected] of Object.entries({
    en: [
      "Minted to the pool",
      `Minted to ${short}`,
      "Transferred to the pool",
      `Transferred to ${short}`,
    ],
    ja: ["賞品プールに発行", `${short} に発行`, "賞品プールに移転", `${short} に移転`],
    "zh-CN": ["已铸造到奖池", `已铸造到 ${short}`, "已转入奖池", `已转至 ${short}`],
    ko: ["경품 풀에 발행", `${short} 지갑에 발행`, "경품 풀로 전송", `${short} 지갑으로 전송`],
  })) {
    await page.goto("/?coin=01&lang=" + locale)
    const dialog = page.getByRole("dialog", { name: "Theron Owl", exact: true })
    await expect(dialog.getByRole("heading", { level: 2 })).toHaveText("Theron Owl")
    await expect(dialog.getByRole("button", { name: /^\d+$/ })).toHaveCount(0)
    await page.locator('[data-tab="Activity"]').click()
    await expect(page.getByRole("tabpanel").locator("li b")).toHaveText(expected)
  }
})

test("an unread coin has unknown ownership until the index checks it", async ({ page }) => {
  let indexed = false
  await page.route("**/api/assets/79", async (route) => {
    const response = await route.fetch()
    const data = await response.json()
    await route.fulfill({
      json: {
        ...data,
        index: { ...data.index, indexedAt: Date.now() },
        pool: poolAddress.toBase58(),
        asset: { serial: 79, id: assetAddress(79).toBase58(), minted: false, indexed },
        history: [],
      },
    })
  })
  await page.goto("/?coin=79")
  const coin = page.getByRole("dialog")
  await expect(coin.locator(".chip-status")).toHaveText("Ownership unavailable")
  const price = await coin.locator(".coin-price").boundingBox()
  const chart = await coin.getByRole("figure").boundingBox()
  expect(chart!.y - (price!.y + price!.height)).toBeLessThanOrEqual(8)
  await coin.getByRole("tab", { name: "Proof" }).click()
  await expect(coin.getByRole("tabpanel")).toContainText("Ownership unavailable")
  await coin.getByRole("tab", { name: "Activity" }).click()
  await expect(coin.getByRole("tabpanel")).toContainText("Transfer history unavailable")
  indexed = true
  await page.reload()
  await expect(coin.locator(".chip-status")).toHaveText("Not minted")
  await coin.getByRole("tab", { name: "Proof" }).click()
  await expect(coin.getByRole("tabpanel")).toContainText("Not minted")
})

test("deep links open the coin sheet and the token ticket on Market", async ({ page }) => {
  const detailRequest = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/assets/12")
  await page.goto("/coins/12")
  const response = await detailRequest
  const detail = await response.json()
  await expect(page).toHaveURL(/\/\?coin=12$/)
  const coin = page.getByRole("dialog", { name: "Castorin Laureate" })
  await expect(coin).toBeVisible()
  // One real action for a coin still in the pool; the marketplace actions exist only as a disabled slot.
  const actions = coin.locator(".coin-actions")
  await expect(actions.locator(".sk")).toHaveCount(0)
  if (response.status() === 503) {
    await expect(coin.locator(".chip-status")).toHaveText("Coin data unavailable")
    await expect(actions.getByRole("button", { name: "Try again" })).toBeEnabled()
  } else if (!detail.index?.indexedAt || detail.asset?.indexed === false) {
    await expect(coin.locator(".chip-status")).toHaveText("Ownership unavailable")
    await expect(actions.getByRole("button")).toHaveCount(0)
  } else {
    await expect(actions.getByRole("button")).not.toHaveCount(0)
    for (const button of await actions.getByRole("button").all())
      if ((await button.innerText()) !== "Draw for a chance") await expect(button).toBeDisabled()
  }
  await page.goto("/pay")
  await expect(page.getByRole("dialog", { name: "Pay with a token" })).toBeVisible()
})

test("Profile asks a signed-out visitor to sign in", async ({ page }) => {
  await page.goto("/profile")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Profile")
  await expect(page.getByText("Sign in to see your coins")).toBeVisible()
  await page.getByText("Pulls", { exact: true }).click()
  await expect(page.getByText("Sign in to see your pulls")).toBeVisible()
})

for (const [locale, unavailable, empty] of [
  ["en", "The index has no successful snapshot yet.", "No coins in this snapshot"],
  ["ja", "在庫情報をまだ取得できていません。", "この取得時点で保有コインはありません"],
  ["zh-CN", "尚未成功获取库存快照。", "此次快照中没有持有的硬币"],
  ["ko", "아직 재고 정보를 가져오지 못했습니다.", "이 조회 시점에는 보유한 코인이 없습니다"],
])
  test(`a connected Profile retries a cold holdings read in ${locale}`, async ({ page }) => {
    const wallet = Keypair.generate()
    await injectWallet(page, wallet, {
      beforeSign: () => {
        throw new Error("Unexpected signature request")
      },
    })
    let failed = true
    const methods: string[] = []
    await page.route("**/api/inventory?**", (route) => {
      expect(new URL(route.request().url()).searchParams.get("owner")).toBe(
        wallet.publicKey.toBase58(),
      )
      methods.push(route.request().method())
      return failed
        ? route.fulfill({
            status: 503,
            json: {
              error: "The index has no successful snapshot yet.",
              code: "unavailable",
              index: { indexedAt: null, lastError: "RPC HTTP 403" },
            },
          })
        : route.fulfill({
            json: {
              total: 0,
              pages: 1,
              items: [],
              index: { indexedAt: Date.now(), indexedSlot: 123, ageMs: 0 },
            },
          })
    })
    await page.goto("/profile?signer=injected&lang=" + locale)
    await page.locator("#p-wallet").getByRole("button").click()
    await expect(page.locator("#p-coins")).toContainText(unavailable)
    await expect(page.locator("#p-coins")).not.toContainText(empty)
    failed = false
    await page.locator("#p-coins").getByRole("button").click()
    await expect(page.locator("#p-coins")).toContainText(empty)
    expect(methods).toEqual(["GET", "GET"])
  })

test("both pages expose their main heading and canonical URL before JavaScript runs", async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({ javaScriptEnabled: false, baseURL })
  try {
    const page = await context.newPage()
    for (const path of ["/", "/profile"]) {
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
  } finally {
    await context.close()
  }
})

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
