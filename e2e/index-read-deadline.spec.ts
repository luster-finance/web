import { expect, test, type Page, type Route, type TestInfo } from "@playwright/test"

import { fixtureWallet, pool } from "../scripts/design-review/data"
import { metadata } from "../src/inventory/v3"
import { firstWallet, useTestWallet } from "./read-only-wallet"
import { markDocument } from "./same-document"

const inventoryPath = /\/api\/v3\/inventory\?/
const ownedPath = /\/api\/v3\/inventory\?.*\bowner=/
const eventsPath = "**/api/v3/events?*"
const index = {
  indexedAt: Date.now(),
  running: false,
  pool: { seeded: 100, pending: 0, availableSerials: [7, 29, 41] },
}
const inventory = { index, total: 0, pages: 1, items: [] }
const events = {
  pages: 1,
  items: [{ kind: "settle", ok: true, serials: [10], signature: "fixture-pull", blockTime: null }],
}

async function stallFirst(page: Page, path: string | RegExp, json: object) {
  const seen = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let requests = 0
  await page.route(path, async (route) => {
    if (++requests > 1) return route.fulfill({ json })
    seen.resolve()
    await release.promise
    await route.abort().catch(() => {})
  })
  page.once("close", () => release.resolve())
  return { seen: seen.promise, requests: () => requests, release: release.resolve }
}

async function capture(page: Page, info: TestInfo, label: string, target: string) {
  if (!process.env.LUSTER_READ_DEADLINE_SHOTS) return
  if ((page.viewportSize()?.width ?? 0) < 640)
    await page
      .locator(target)
      .evaluate((node) => node.scrollIntoView({ behavior: "instant", block: "center" }))
  const path = info.outputPath(label + ".png")
  await page.screenshot({ path, animations: "disabled" })
  await info.attach(label, { path, contentType: "image/png" })
}

const readPool = (route: Route) => route.fulfill({ json: inventory })
const emptyEvents = (route: Route) => route.fulfill({ json: { pages: 1, items: [] } })
const nextRead = (page: Page) => page.clock.fastForward(12_000)
const nav = (page: Page, to: string) =>
  page.locator(`#main-navigation a[data-locale-path="${to}"]`).click()

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.clock.install()
  await page.route(inventoryPath, readPool)
  await page.route(eventsPath, emptyEvents)
})

test("Gacha shows pool and history failures, then Retry recovers both", async ({ page }, info) => {
  const stock = await stallFirst(page, inventoryPath, inventory)
  const recent = await stallFirst(page, eventsPath, events)
  try {
    await page.goto("/?lang=en")
    await Promise.all([stock.seen, recent.seen])
    await expect(page.locator("#m-action button")).toBeEnabled()
    await nextRead(page)
    await capture(page, info, "gacha-after-deadline", "#m-left")
    const status = page.locator("#m-fresh")
    await expect(status).toContainText("Pool unavailable", { timeout: 3_000 })
    await expect(page.locator("#m-recent")).toContainText("Recent pulls unavailable.")
    await status.getByRole("button", { name: "Retry" }).click()
    await expect(page.locator("#m-left")).toHaveText("3/100")
    await expect(page.locator("#m-ev")).not.toHaveText("—")
    await expect(page.locator("#m-recent button")).toHaveCount(1)
    await capture(page, info, "gacha-recovered", "#m-left")
    expect([stock.requests(), recent.requests()]).toEqual([2, 2])
  } finally {
    stock.release()
    recent.release()
  }
})

test("a history-only failure recovers after same-document navigation", async ({ page }, info) => {
  const recent = await stallFirst(page, eventsPath, events)
  try {
    await page.goto("/?lang=en")
    await recent.seen
    await expect(page.locator("#m-left")).toHaveText("3/100")
    await nextRead(page)
    await expect(page.locator("#m-recent")).toContainText("Recent pulls unavailable.", {
      timeout: 3_000,
    })
    await expect(page.locator("#m-fresh")).toBeEmpty()
    await capture(page, info, "history-unavailable", "#m-recent")
    const sameDocument = await markDocument(page)
    await nav(page, "/market")
    await expect(page.locator("#market-left")).toHaveText("3 of 100 coins left")
    await nav(page, "/")
    await expect(page.locator("#m-recent button")).toHaveCount(1)
    expect(await sameDocument()).toBe(true)
    expect(recent.requests()).toBe(2)
    await capture(page, info, "history-recovered", "#m-recent")
  } finally {
    recent.release()
  }
})

test("Market offers Retry and shows the odds from the new inventory", async ({ page }, info) => {
  const pending = await stallFirst(page, inventoryPath, inventory)
  try {
    await page.goto("/market?lang=en")
    await pending.seen
    await expect(page.getByRole("button", { name: "In gacha" })).toBeEnabled()
    await nextRead(page)
    await capture(page, info, "market-after-deadline", "#market-left")
    const status = page.locator("#market-fresh")
    await expect(status).toContainText("Pool unavailable", { timeout: 3_000 })
    await status.getByRole("button", { name: "Retry" }).click()
    await expect(page.locator('[data-serial="7"]')).toContainText("Draw odds: 1/3")
    await capture(page, info, "market-recovered", "#market-left")
    expect(pending.requests()).toBe(2)
  } finally {
    pending.release()
  }
})

test("coin Proof offers Retry and shows ownership from the new detail", async ({ page }, info) => {
  const pending = await stallFirst(page, "**/api/v3/assets/12", {
    pool,
    index,
    asset: { serial: 12, id: pool, minted: true, inEscrow: true },
    history: [],
  })
  try {
    await page.goto("/coins/12?lang=en")
    await pending.seen
    await page.getByRole("tab", { name: "Proof" }).click()
    await nextRead(page)
    await capture(page, info, "coin-after-deadline", "#coin-page .coin-panel")
    const coin = page.locator("#coin-page")
    await expect(coin.locator(".chip-status")).toHaveText("Holder unavailable", {
      timeout: 3_000,
    })
    await coin.getByRole("button", { name: "Try again" }).click()
    await expect(coin.locator(".chip-status")).toHaveText("In the pool")
    await capture(page, info, "coin-recovered", "#coin-page .coin-panel")
    expect(pending.requests()).toBe(2)
  } finally {
    pending.release()
  }
})

test("Profile offers Retry and shows the wallet's recovered coins", async ({ page }, info) => {
  const preview = !!process.env.PR_PREVIEW_URL
  const owner = preview ? fixtureWallet : firstWallet
  const pending = await stallFirst(page, ownedPath, {
    ...inventory,
    items: [{ serial: 79, metadata: metadata(79), minted: true, owner }],
    total: 1,
  })
  try {
    if (preview) await page.goto("/profile?lang=en&purchase=approval")
    else {
      await useTestWallet(page)
      await page.route("https://api.devnet.solana.com/**", (route) =>
        route.fulfill({ json: { result: { value: 42_000_000 } } }),
      )
      await page.goto("/profile?lang=en&signer=injected")
      await page.locator(".account .sign-in").click()
    }
    await pending.seen
    await nextRead(page)
    await capture(page, info, "profile-after-deadline", "#p-coins")
    const coins = page.locator("#p-coins")
    await coins.getByRole("button", { name: "Try again" }).click({ timeout: 3_000 })
    await expect(coins.locator(".prize-name")).toHaveText("Rialva Mandorla Ducat")
    await capture(page, info, "profile-recovered", "#p-coins")
    expect(pending.requests()).toBe(2)
  } finally {
    pending.release()
  }
})
