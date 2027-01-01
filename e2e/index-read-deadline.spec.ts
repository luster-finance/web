import { expect, type Locator, type Page, type Request, type Route } from "@playwright/test"

import { fixtureWallet, pool } from "../scripts/design-review/data"
import { message } from "../src/i18n/messages"
import { metadata } from "../src/inventory/v3"
import { expectCoinOwnership } from "./coin-ownership"
import { firstWallet, useTestWallet } from "./read-only-wallet"
import { markDocument } from "./same-document"
import { test } from "./test"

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
  const seen = Promise.withResolvers<Request>()
  const release = Promise.withResolvers<void>()
  let requests = 0
  await page.route(path, async (route) => {
    if (++requests > 1) return route.fulfill({ json })
    seen.resolve(route.request())
    await release.promise
    await route.abort().catch(() => {})
  })
  return { seen: seen.promise, requests: () => requests, release: release.resolve }
}

const readPool = (route: Route) => route.fulfill({ json: inventory })
const emptyEvents = (route: Route) => route.fulfill({ json: { pages: 1, items: [] } })
const nextRead = (page: Page) => page.clock.fastForward(10_000)
const nav = (page: Page, to: string) =>
  page.locator(`#main-navigation a[data-locale-path="${to}"]`).click()

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.clock.install()
  await page.route(inventoryPath, readPool)
  await page.route(eventsPath, emptyEvents)
})

test("Gacha shows pool and history failures, then Retry recovers both", async ({ page }) => {
  const stock = await stallFirst(page, inventoryPath, inventory)
  const recent = await stallFirst(page, eventsPath, events)
  try {
    await page.goto("/?lang=en")
    await Promise.all([stock.seen, recent.seen])
    await expect(page.locator("#m-action button")).toBeEnabled()
    await nextRead(page)
    const status = page.locator("#m-fresh")
    await expect(status).toContainText("Pool unavailable", { timeout: 3_000 })
    await expect(page.locator("#m-recent")).toContainText("Recent pulls unavailable.")
    await status.getByRole("button", { name: "Retry" }).click()
    await expect(page.locator("#m-left")).toHaveText("3/100")
    await expect(page.locator("#m-ev")).not.toHaveText("—")
    await expect(page.locator("#m-recent button")).toHaveCount(1)
    expect([stock.requests(), recent.requests()]).toEqual([2, 2])
  } finally {
    stock.release()
    recent.release()
  }
})

test("a history-only failure recovers after same-document navigation", async ({ page }) => {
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
    const sameDocument = await markDocument(page)
    await nav(page, "/market")
    await expect(page.locator("#market-left")).toHaveText("3 of 100 coins left")
    await nav(page, "/")
    await expect(page.locator("#m-recent button")).toHaveCount(1)
    expect(await sameDocument()).toBe(true)
    expect(recent.requests()).toBe(2)
  } finally {
    recent.release()
  }
})

test("Market starts a fresh inventory read when navigation leaves an aged pending read", async ({
  page,
}) => {
  const stock = await stallFirst(page, inventoryPath, inventory)
  try {
    await page.goto("/?lang=en")
    const oldRequest = await stock.seen
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 500))
    await expect(page.locator("#m-action button")).toBeEnabled()
    expect(stock.requests()).toBe(1)
    const sameDocument = await markDocument(page)
    await page.clock.runFor(6_000)

    await page.locator('#main-navigation a[data-locale-path="/market"]').press("Enter")
    await expect
      .poll(
        async () => {
          // The new route mounts its reader after the next frame.
          await page.clock.runFor(32)
          return stock.requests()
        },
        { timeout: 8_000 },
      )
      .toBe(2)
    expect(oldRequest.failure()).toBeNull()
    await expect(page.locator("#market-left")).toHaveText("3 of 100 coins left", { timeout: 3_000 })
    expect(await sameDocument()).toBe(true)

    await page.clock.runFor(4_001)
    await expect.poll(() => oldRequest.failure()).not.toBeNull()
    await expect(page.locator("#market-left")).toHaveText("3 of 100 coins left")
    await expect(page.locator("#market-fresh")).toBeEmpty()
  } finally {
    stock.release()
  }
})

test("Market offers Retry and shows the odds from the new inventory", async ({ page }) => {
  const pending = await stallFirst(page, inventoryPath, inventory)
  try {
    await page.goto("/market?lang=en")
    await pending.seen
    await expect(page.getByRole("button", { name: "In gacha" })).toBeEnabled()
    await nextRead(page)
    const status = page.locator("#market-fresh")
    await expect(status).toContainText("Pool unavailable", { timeout: 3_000 })
    await status.getByRole("button", { name: "Retry" }).click()
    await expect(page.locator('[data-serial="7"]')).toContainText("Draw odds: 1/3")
    expect(pending.requests()).toBe(2)
  } finally {
    pending.release()
  }
})

for (const oldAnswer of ["times out", "arrives late"] as const) {
  test(`Market keeps the newer Retry result when the old read ${oldAnswer}`, async ({ page }) => {
    const started = Promise.withResolvers<Request>()
    const failInitial = Promise.withResolvers<void>()
    const finishOld = Promise.withResolvers<void>()
    let reads = 0
    await page.route(inventoryPath, async (route) => {
      const params = new URL(route.request().url()).searchParams
      if (params.get("limit") !== "1" || params.has("owner")) return route.fallback()
      if (++reads === 1) {
        await failInitial.promise
        return route.fulfill({ status: 503, json: {} }).catch(() => {})
      }
      if (reads === 2) {
        started.resolve(route.request())
        await finishOld.promise
        if (oldAnswer === "arrives late")
          return route.fulfill({ json: { ...inventory, index: { ...index, running: true } } })
        return route.abort().catch(() => {})
      }
      return route.fulfill({
        json: {
          ...inventory,
          index: { ...index, pool: { ...index.pool, availableSerials: [7, 29] } },
        },
      })
    })

    try {
      await page.goto("/market?lang=en")
      await expect(page.getByRole("button", { name: "In gacha" })).toBeEnabled()
      failInitial.resolve()
      const status = page.locator("#market-fresh")
      await expect(status).toContainText("Pool unavailable")
      const retry = status.getByRole("button", { name: "Retry" })
      await retry.click()
      const oldRequest = await started.promise
      await page.clock.pauseAt(await page.evaluate(() => Date.now() + 500))
      await page.clock.runFor(6_000)
      await retry.press("Enter")
      const left = page.locator("#market-left")
      await expect(left).toHaveText("2 of 100 coins left")
      expect(reads).toBe(3)
      expect(oldRequest.failure()).toBeNull()

      if (oldAnswer === "arrives late") {
        finishOld.resolve()
        const response = await oldRequest.response()
        expect(await response?.finished()).toBeNull()
      }
      await page.clock.runFor(4_001)
      if (oldAnswer === "times out") await expect.poll(() => oldRequest.failure()).not.toBeNull()
      await expect(left).toHaveText("2 of 100 coins left", { timeout: 500 })
      await expect(status).toBeEmpty()
      await page.clock.runFor(10_000)
      expect(reads).toBe(3)
    } finally {
      failInitial.resolve()
      finishOld.resolve()
    }
  })
}

const readFailures = [
  ["en", "Couldn't load this data. Check your connection and try again."],
  ["ja", "データを読み込めません。通信を確認して、もう一度お試しください。"],
  ["zh-CN", "无法加载数据。请检查网络连接后重试。"],
  ["ko", "데이터를 불러올 수 없습니다. 연결을 확인한 후 다시 시도해 주세요."],
] as const

async function expectWholeLastWord(alert: Locator) {
  const lines = await alert.locator("p").evaluate(async (paragraph) => {
    await document.fonts.ready
    const text = paragraph.firstChild!
    const range = document.createRange()
    range.setStart(text, paragraph.textContent!.lastIndexOf(" ") + 1)
    range.setEnd(text, paragraph.textContent!.length)
    return range.getClientRects().length
  })
  expect(lines).toBe(1)
}

for (const [locale, errorMessage] of readFailures) {
  test(`coin Proof shows the localized read failure and recovers (${locale})`, async ({ page }) => {
    if (locale === "ko") await page.setViewportSize({ width: 390, height: 844 })
    const pending = await stallFirst(page, "**/api/v3/assets/12", {
      pool,
      index,
      asset: { serial: 12, id: pool, minted: true, inEscrow: true },
      history: [],
    })
    try {
      await page.goto(`/coins/12?lang=${locale}`)
      await pending.seen
      await page.getByRole("tab", { name: message("Proof", locale) }).click()
      await nextRead(page)
      const coin = page.locator("#coin-page")
      await expect(coin.locator(".chip-status")).toHaveText(message("Holder unavailable", locale), {
        timeout: 3_000,
      })
      await expect(coin.getByRole("alert").locator("p")).toHaveText(errorMessage, {
        timeout: 3_000,
      })
      if (locale === "ko") await expectWholeLastWord(coin.getByRole("alert"))
      await coin.getByRole("button", { name: message("Try again", locale) }).click()
      await expectCoinOwnership(coin, message("In the pool", locale))
      expect(pending.requests()).toBe(2)
    } finally {
      pending.release()
    }
  })

  test(`Profile shows the localized read failure and recovers (${locale})`, async ({ page }) => {
    if (locale === "ko") await page.setViewportSize({ width: 390, height: 844 })
    const preview = !!process.env.PR_PREVIEW_URL
    const owner = preview ? fixtureWallet : firstWallet
    const pending = await stallFirst(page, ownedPath, {
      ...inventory,
      items: [{ serial: 79, metadata: metadata(79), minted: true, owner }],
      total: 1,
    })
    try {
      if (preview) await page.goto(`/profile?lang=${locale}&purchase=approval`)
      else {
        await useTestWallet(page)
        await page.route("https://api.devnet.solana.com/**", (route) =>
          route.fulfill({ json: { result: { value: 42_000_000 } } }),
        )
        await page.goto(`/profile?lang=${locale}&signer=injected`)
        await page.locator(".account .sign-in").click()
      }
      await pending.seen
      await nextRead(page)
      const coins = page.locator("#p-coins")
      await expect(coins.getByRole("alert").locator("p")).toHaveText(errorMessage, {
        timeout: 3_000,
      })
      if (locale === "ko") await expectWholeLastWord(coins.getByRole("alert"))
      await coins.getByRole("button", { name: message("Try again", locale) }).click()
      await expect(coins.locator(".prize-name")).toHaveText("Rialva Mandorla Ducat")
      expect(pending.requests()).toBe(2)
    } finally {
      pending.release()
    }
  })
}
