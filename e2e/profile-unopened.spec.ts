import { expect, type Page } from "@playwright/test"
import { PublicKey } from "@solana/web3.js"

import { clusters } from "../src/clusters"
import { asset, coinDisplayName } from "../src/inventory/v3"
import { price, serve } from "./draw-chain"
import {
  indexSlot,
  profileFixture,
  serial,
  ticketAccount,
  updatePurchase,
} from "./profile-unopened-fixture"
import { firstWallet, useTestWallet } from "./read-only-wallet"
import { savePurchases } from "./saved-purchase"
import { test } from "./test"

const coins = (page: Page) => page.locator("#p-coins")
const cards = (page: Page) => coins(page).locator("button.prize")
const pack = (page: Page) => coins(page).locator(".prize-pack")
const names = (page: Page) => cards(page).locator(".prize-name")
const target = coinDisplayName(asset(serial))
const path = "/profile?lang=en&signer=injected"

async function signIn(page: Page) {
  await page.goto(path)
  await page.locator(".account .sign-in").click()
}

test("Profile replaces a saved unopened pack with one coin after another tab opens it", async ({
  page,
  context,
}) => {
  const { operations, writes } = await profileFixture(page)
  await signIn(page)
  await expect(pack(page)).toBeVisible()
  await expect(coins(page).getByRole("status")).toHaveCount(0)
  await expect(cards(page)).toHaveCount(0, { timeout: 2500 })
  await expect(coins(page).locator('a[href*="/coins/"]')).toHaveCount(0)
  await expect(coins(page).getByText(target)).toHaveCount(0)
  expect(operations.filter(({ method }) => method === "getAccountInfo")).toEqual([])
  await page.reload()
  await page.locator(".account .sign-in").click()
  await expect(pack(page)).toBeVisible()
  await expect(coins(page).getByRole("status")).toHaveCount(0)
  await expect(cards(page)).toHaveCount(0)

  const other = await context.newPage()
  await other.goto("/gacha/pack.webp")
  await pack(page).focus()
  await updatePurchase(other, true)
  await expect(pack(page)).toHaveCount(0)
  await expect(names(page)).toHaveText([target])
  await expect(page.locator("input[value=coins]")).toBeFocused()
  await page.locator('#main-navigation a[data-locale-path="/market"]').click()
  await expect(page).toHaveURL(/\/market\?/)
  await page.goBack()
  await expect(page).toHaveURL(/\/profile\?/)
  await expect(names(page)).toHaveText([target])
  await expect(pack(page)).toHaveCount(0)
  expect(writes).toEqual([])
})

test("Profile does not request the image of a withheld coin", async ({ page }) => {
  const serial = 32
  await profileFixture(page, { savedSerial: serial, serials: [serial] })
  const images: string[] = []
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.includes("/coins/pillars")) images.push(request.url())
  })
  await signIn(page)
  await expect(pack(page)).toBeVisible()
  await expect(coins(page).getByRole("status")).toHaveCount(0)
  await expect(cards(page)).toHaveCount(0, { timeout: 2500 })
  expect(images).toEqual([])
})

test("Profile waits for the confirmed ticket after receiving owned inventory", async ({ page }) => {
  const index = Promise.withResolvers<void>()
  const ticket = Promise.withResolvers<void>()
  const { open, operations, replies, writes } = await profileFixture(page, {
    saved: false,
    serials: [1, serial],
    wait: ticket.promise,
    waitForIndex: index.promise,
  })
  try {
    await signIn(page)
    await expect(pack(page)).toBeVisible()
    await expect(coins(page).getByRole("status")).toBeAttached()
    expect(replies).toEqual([])
    await pack(page).focus()
    index.resolve()
    await expect.poll(() => replies, { timeout: 2500 }).toEqual(["inventory", "ticket"])
    await expect(cards(page)).toHaveCount(0)
    expect(operations.filter(({ method }) => method === "getAccountInfo")).toEqual([
      {
        method: "getAccountInfo",
        params: [
          open.ticket,
          { encoding: "base64", commitment: "confirmed", minContextSlot: indexSlot },
        ],
      },
    ])
    ticket.resolve()
    await expect(names(page)).toHaveText([coinDisplayName(asset(1))])
    await expect(pack(page)).toBeFocused()
    expect(writes).toEqual([])
  } finally {
    index.resolve()
    ticket.resolve()
  }
})

for (const state of [
  "pending",
  "refunded",
  "old",
  "limited",
  "failed",
  "closed",
  "timeout",
  "missingSlot",
] as const) {
  test(`Profile handles the ${state} case for an unsaved purchase`, async ({ page }) => {
    const wait = Promise.withResolvers<void>()
    const { operations, replies, writes } = await profileFixture(page, {
      saved: false,
      state: state === "missingSlot" ? "won" : state,
      serials: [1],
      wait: state === "timeout" ? wait.promise : undefined,
      missingSlot: state === "missingSlot",
    })
    try {
      if (state === "limited") await page.clock.install()
      await signIn(page)
      if (state === "pending" || state === "refunded") {
        await expect(names(page)).toHaveText([coinDisplayName(asset(1))])
      } else {
        await expect(coins(page).getByRole("alert")).toBeVisible({ timeout: 12_000 })
        await expect(cards(page)).toHaveCount(0)
      }
      await expect(pack(page)).toBeVisible()
      expect(replies).toEqual(state === "missingSlot" ? ["inventory"] : ["inventory", "ticket"])
      if (state === "limited") {
        const retry = coins(page).getByRole("button", { name: "Try again" })
        await page.clock.fastForward(10_000)
        await retry.click()
        await expect.poll(() => replies).toEqual(["inventory", "ticket", "inventory"])
        await expect(coins(page).getByRole("alert")).toBeVisible()
        expect(operations.filter(({ method }) => method === "getAccountInfo")).toHaveLength(1)
      }
      expect(operations.filter(({ method }) => method === "getMultipleAccounts")).toHaveLength(
        state === "closed" ? 1 : 0,
      )
      expect(writes).toEqual([])
    } finally {
      wait.resolve()
    }
  })
}

test("Profile keeps the other coins in order and backs up from an empty last page", async ({
  page,
}) => {
  const serials = Array.from({ length: 20 }, (_, index) => index + 1)
  const { operations } = await profileFixture(page, { saved: false, serials: [...serials, serial] })
  const next = coins(page).getByRole("button", { name: "Next" })
  await signIn(page)
  await expect(names(page)).toHaveText(serials.map((serial) => coinDisplayName(asset(serial))))
  await next.click()
  await expect(pack(page)).toBeVisible({ timeout: 3000 })
  await expect(next).toHaveCount(0)
  await expect(names(page)).toHaveText(serials.map((serial) => coinDisplayName(asset(serial))))
  expect(operations.filter(({ method }) => method === "getAccountInfo")).toHaveLength(1)
})

test("Profile uses a result saved by another tab while the ticket is still open", async ({
  page,
  context,
}) => {
  const gate = Promise.withResolvers<void>()
  const { replies } = await profileFixture(page, {
    saved: false,
    serials: [1, serial],
    wait: gate.promise,
  })
  try {
    await signIn(page)
    await expect.poll(() => replies).toEqual(["inventory", "ticket"])
    const other = await context.newPage()
    await other.goto("/gacha/pack.webp")
    await updatePurchase(other, false)
    await expect(pack(page)).toBeVisible()
    await expect(names(page)).toHaveText([coinDisplayName(asset(1))])
    expect(replies.filter((reply) => reply === "ticket")).toHaveLength(1)
  } finally {
    gate.resolve()
  }
})

test("Profile checks an unfinished ticket again when owned inventory refreshes", async ({
  page,
}) => {
  const { open, replies } = await profileFixture(page, { saved: false, serials: [1, serial] })
  const value = await ticketAccount("pending")
  let settled = false
  await page.route(
    "**/api/v3/inventory?*owner=*",
    (route) =>
      route.fulfill({
        json: {
          index: { indexedSlot: indexSlot - 1, running: true },
          pages: 1,
          total: 1,
          items: [{ serial: 1 }],
        },
      }),
    { times: 1 },
  )
  await page.route(clusters.devnet.rpc, (route) => {
    const { id, method, params } = route.request().postDataJSON()
    if (settled || method !== "getAccountInfo" || params[0] !== open.ticket) return route.fallback()
    return route.fulfill({
      json: { jsonrpc: "2.0", id, result: { context: { slot: indexSlot - 1 }, value } },
    })
  })
  await page.clock.install()
  await signIn(page)
  await expect(names(page)).toHaveText([coinDisplayName(asset(1))])
  settled = true
  await page.clock.fastForward(10_100)
  await expect.poll(() => replies).toEqual(["inventory", "ticket"])
  await expect(pack(page)).toBeVisible()
  await expect(names(page)).toHaveText([coinDisplayName(asset(1))])
})

test("Profile puts away a stale ticket response after wallet switch and sign-out", async ({
  page,
  context,
}) => {
  const gate = Promise.withResolvers<void>()
  const { replies } = await profileFixture(page, { saved: false, wait: gate.promise })
  try {
    await signIn(page)
    await expect.poll(() => replies).toEqual(["inventory", "ticket"])
    const first = page.locator("#p-wallet a").filter({ hasText: firstWallet.slice(0, 4) })
    await expect(first).toBeVisible()
    await page.locator(".account-trigger").click()
    await page.getByRole("menuitem", { name: "Sign out" }).click()
    await expect(coins(page)).toContainText("Sign in to see your coins")
    await expect(pack(page)).toHaveCount(0)
    await page.evaluate(() =>
      sessionStorage.setItem("shell-test-wallet", "22222222222222222222222222222222"),
    )
    await page.locator(".account .sign-in").click()
    await expect(names(page)).toHaveText([target])
    gate.resolve()
    const other = await context.newPage()
    await other.goto("/gacha/pack.webp")
    await updatePurchase(other, true)
    await expect(names(page)).toHaveText([target])
    await expect(pack(page)).toHaveCount(0)
  } finally {
    gate.resolve()
  }
})

test("Profile without an open ticket keeps historical coins and makes no ticket read", async ({
  page,
}) => {
  const { replies } = await profileFixture(page, { unopened: false })
  await signIn(page)
  await expect(names(page)).toHaveText([target])
  await expect(pack(page)).toHaveCount(0)
  expect(replies).toEqual(["inventory"])
})

test("Profile uses finalized history to withhold the coin of a closed ticket", async ({
  page,
}, info) => {
  const { chain, control } = await serve(page, undefined, { injectSigner: false })
  const open = await chain.startLegacy(price)
  const won = await chain.settle()
  await chain.claim(new PublicKey(chain.facts.treasury))
  await chain.close()
  const buyer = chain.buyer.toBase58()
  await useTestWallet(page)
  await savePurchases(page, buyer, [], [], open)
  const other = won.position === 1 ? 2 : 1
  await page.route("**/api/v3/inventory?*owner=*", (route) =>
    route.fulfill({
      json: {
        index: { indexedSlot: chain.slot() },
        total: 2,
        pages: 1,
        items: [{ serial: other }, { serial: won.position }],
      },
    }),
  )
  const reads: string[] = []
  await page.route(clusters.devnet.rpc, (route) => {
    const { method, params } = route.request().postDataJSON()
    if (params[0] === open.ticket || ["getMultipleAccounts", "getTransaction"].includes(method))
      reads.push(method)
    return route.fallback()
  })
  await page.goto(path)
  await page.evaluate((address) => sessionStorage.setItem("shell-test-wallet", address), buyer)
  await page.locator(".account .sign-in").click()
  await expect(pack(page)).toBeVisible()
  await expect(names(page)).toHaveText([coinDisplayName(asset(other))])
  expect(reads[0]).toBe("getAccountInfo")
  expect(reads).toContain("getTransaction")
  await info.attach("closed-ticket-rpc", {
    body: JSON.stringify(reads),
    contentType: "application/json",
  })
  expect(control.quoted).toEqual([])
  expect(chain.calls.sent).toBe(0)
})

test("Profile stops reading a closed ticket after four unfinished finalized results", async ({
  page,
}) => {
  const { chain, control } = await serve(page, undefined, { injectSigner: false })
  const open = await chain.startLegacy(price)
  const buyer = chain.buyer.toBase58()
  await useTestWallet(page)
  await savePurchases(page, buyer, [], [], open)
  await page.route("**/api/v3/inventory?*owner=*", (route) =>
    route.fulfill({
      json: {
        index: { indexedSlot: chain.slot() },
        total: 1,
        pages: 1,
        items: [{ serial }],
      },
    }),
  )
  let confirmed = 0
  const finalized: number[] = []
  await page.route(clusters.devnet.rpc, (route) => {
    const { id, method, params } = route.request().postDataJSON()
    if (method === "getAccountInfo" && params[0] === open.ticket) {
      confirmed++
      return route.fulfill({
        json: { jsonrpc: "2.0", id, result: { context: { slot: chain.slot() }, value: null } },
      })
    }
    if (method === "getMultipleAccounts" && params[0][0] === open.ticket) finalized.push(Date.now())
    return route.fallback()
  })
  await page.clock.install()
  await page.goto(path)
  await page.evaluate((address) => sessionStorage.setItem("shell-test-wallet", address), buyer)
  await page.locator(".account .sign-in").click()
  await expect(pack(page)).toBeVisible()
  await expect.poll(() => finalized.length).toBe(1)
  await expect(coins(page).getByRole("status")).toBeAttached()
  await expect(cards(page)).toHaveCount(0)
  await expect(coins(page).getByRole("alert")).toBeVisible({ timeout: 20_000 })
  expect(finalized).toHaveLength(4)
  for (let i = 1; i < finalized.length; i++)
    expect(finalized[i] - finalized[i - 1]).toBeGreaterThanOrEqual(4_900)
  await page.clock.fastForward(6_000)
  expect(confirmed).toBe(1)
  expect(finalized).toHaveLength(4)
  await expect(cards(page)).toHaveCount(0)
  await expect(pack(page)).toBeVisible()
  expect(control.quoted).toEqual([])
  expect(chain.calls.sent).toBe(0)
})
