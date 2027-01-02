import { expect, type Page } from "@playwright/test"
import { PublicKey } from "@solana/web3.js"

import { clusters } from "../src/clusters"
import { machineTicket, poolAddress } from "../src/contracts/idl/sdk/gacha.mts"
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
import { purchaseKey, savePurchases } from "./saved-purchase"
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

for (const stale of ["old response", 1, 3, 4] as const) {
  test(`Profile retries a ticket read below the minimum slot (${stale})`, async ({ page }) => {
    const { open, replies, writes } = await profileFixture(page, {
      saved: false,
      serials: [1, serial],
    })
    const reads: { at: number; params: unknown[] }[] = []
    const account = await ticketAccount("won")
    await page.route(clusters.devnet.rpc, (route) => {
      const { id, method, params } = route.request().postDataJSON()
      if (method !== "getAccountInfo" || params[0] !== open.ticket) return route.fallback()
      reads.push({ at: Date.now(), params })
      const behind = stale === "old response" || reads.length <= stale
      const reply =
        behind && stale !== "old response" && reads.length % 2
          ? { error: { code: -32016, message: "Minimum context slot has not been reached" } }
          : { result: { context: { slot: behind ? indexSlot - 1 : indexSlot }, value: account } }
      return route.fulfill({ json: { jsonrpc: "2.0", id, ...reply } })
    })
    await page.clock.install()
    await signIn(page)
    await expect.poll(() => reads.length).toBe(1)
    await expect(coins(page).getByRole("status")).toBeAttached({ timeout: 2_500 })
    await expect(pack(page)).toBeVisible()
    await expect(cards(page)).toHaveCount(0)
    if (stale === 4 || stale === "old response") {
      await expect(coins(page).getByRole("alert")).toBeVisible({ timeout: 10_000 })
      await expect(cards(page)).toHaveCount(0)
    } else await expect(names(page)).toHaveText([coinDisplayName(asset(1))], { timeout: 10_000 })
    await page.clock.fastForward(8_000)
    expect(reads).toHaveLength(stale === "old response" ? 4 : Math.min(stale + 1, 4))
    for (let i = 0; i < reads.length; i++) {
      expect(reads[i].params).toEqual([
        open.ticket,
        { encoding: "base64", commitment: "confirmed", minContextSlot: indexSlot },
      ])
      if (i) expect(reads[i].at - reads[i - 1].at).toBeGreaterThanOrEqual(1_900)
    }
    expect(replies).toEqual(["inventory"])
    expect(writes).toEqual([])
  })
}

for (const leave of ["sign-out", "navigation"] as const) {
  test(`Profile stops waiting for a newer slot on ${leave}`, async ({ page }) => {
    const { open, writes } = await profileFixture(page, { saved: false })
    let reads = 0
    await page.route(clusters.devnet.rpc, (route) => {
      const { id, method, params } = route.request().postDataJSON()
      if (method !== "getAccountInfo" || params[0] !== open.ticket) return route.fallback()
      reads++
      return route.fulfill({
        json: { jsonrpc: "2.0", id, error: { code: -32016, message: "Slot unavailable" } },
      })
    })
    await page.clock.install()
    await signIn(page)
    await expect.poll(() => reads).toBe(1)
    if (leave === "sign-out") {
      await page.locator(".account-trigger").click()
      await page.getByRole("menuitem", { name: "Sign out" }).click()
      await expect(coins(page)).toContainText("Sign in to see your coins")
      await page.evaluate(() =>
        sessionStorage.setItem("shell-test-wallet", "22222222222222222222222222222222"),
      )
      await page.locator(".account .sign-in").click()
      await expect(names(page)).toHaveText([target])
    } else {
      await page.locator('#main-navigation a[data-locale-path="/market"]').click()
      await expect(page).toHaveURL(/\/market\?/)
    }
    await page.clock.fastForward(8_000)
    expect(reads).toBe(1)
    expect(writes).toEqual([])
  })
}

for (const change of ["page", "ticket"] as const) {
  test(`Profile puts away checked cards while switching ${change}`, async ({ page, context }) => {
    const serials = Array.from({ length: 22 }, (_, index) => index + 1)
    const { open } = await profileFixture(page, { serials })
    const gate = Promise.withResolvers<void>()
    await signIn(page)
    await expect(cards(page)).toHaveCount(20)
    await page.route(
      "**/api/v3/inventory?*owner=*",
      async (route) => {
        await gate.promise
        await route.fallback()
      },
      { times: 1 },
    )
    try {
      if (change === "page") await coins(page).getByRole("button", { name: "Next" }).click()
      else {
        const other = await context.newPage()
        await other.goto("/gacha/pack.webp")
        const requestId = "3".repeat(32)
        const ticket = machineTicket(
          poolAddress,
          new PublicKey(firstWallet),
          Buffer.from(requestId, "hex"),
        )
        await other.evaluate(
          ([key, value]) => localStorage.setItem(key, value),
          [
            purchaseKey(firstWallet),
            JSON.stringify({
              open: { ...open, ticket: ticket.toBase58(), requestId },
              results: [],
              refunds: [],
            }),
          ],
        )
      }
      await expect(coins(page).getByRole("status")).toBeAttached()
      await expect(cards(page)).toHaveCount(0)
    } finally {
      gate.resolve()
    }
    if (change === "page")
      await expect(names(page)).toHaveText([21, 22].map((n) => coinDisplayName(asset(n))))
    else await expect(coins(page).getByRole("alert")).toBeVisible()
  })
}

const firstPage = Array.from({ length: 20 }, (_, index) => index + 1)

function ownedPages(page: Page) {
  const reads: number[] = []
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (url.pathname === "/api/v3/inventory" && url.searchParams.has("owner"))
      reads.push(Number(url.searchParams.get("page")))
  })
  return reads
}

for (const saved of [false, true]) {
  test(`Profile does not offer a last page with only the unopened coin (saved=${saved})`, async ({
    page,
    context,
  }) => {
    const reads = ownedPages(page)
    const { operations, writes } = await profileFixture(page, {
      saved,
      serials: [...firstPage, serial],
    })
    const pager = coins(page).getByRole("navigation", { name: "Coin pages" })
    await signIn(page)
    await expect(names(page)).toHaveText(firstPage.map((n) => coinDisplayName(asset(n))))
    await expect(pack(page)).toBeVisible()
    await expect(pager).toHaveCount(0)
    expect(reads).toEqual([1, 2])
    expect(operations.filter(({ method }) => method === "getAccountInfo")).toHaveLength(
      saved ? 0 : 1,
    )
    const other = await context.newPage()
    await other.goto("/gacha/pack.webp")
    await updatePurchase(other, true)
    await expect(pager).toContainText("1 / 2")
    await pager.getByRole("button", { name: "Next" }).click()
    await expect(names(page)).toHaveText([target])
    expect(reads).toEqual([1, 2, 1, 2])
    expect(writes).toEqual([])
  })
}

for (const { title, owned, hidden, pages, readsBeforePaging, unopened } of [
  {
    title: "one ordinary coin remains on the second page",
    owned: [...firstPage, 21, serial],
    hidden: serial,
    pages: 2,
    readsBeforePaging: [1],
    unopened: true,
  },
  {
    title: "one hidden coin is the whole third page",
    owned: [...firstPage, ...firstPage.map((n) => n + 20), serial],
    hidden: serial,
    pages: 2,
    readsBeforePaging: [1, 3],
    unopened: true,
  },
  {
    title: "the hidden coin is on the first page",
    owned: [...firstPage, 21],
    hidden: 1,
    pages: 2,
    readsBeforePaging: [1, 2],
    unopened: true,
  },
  {
    title: "the hidden coin has not been indexed",
    owned: [...firstPage, 21],
    hidden: serial,
    pages: 2,
    readsBeforePaging: [1, 2],
    unopened: true,
  },
  {
    title: "there is no unopened pack",
    owned: [...firstPage, 21],
    hidden: serial,
    pages: 2,
    readsBeforePaging: [1],
    unopened: false,
  },
]) {
  test(`Profile reaches all visible coins when ${title}`, async ({ page }) => {
    const reads = ownedPages(page)
    await profileFixture(page, { unopened, serials: owned, savedSerial: hidden })
    await signIn(page)
    const pager = coins(page).getByRole("navigation", { name: "Coin pages" })
    await expect(pager).toContainText(`1 / ${pages}`)
    expect(reads).toEqual(readsBeforePaging)
    await expect(names(page)).toHaveText(
      owned
        .slice(0, 20)
        .filter((n) => n !== hidden)
        .map((n) => coinDisplayName(asset(n))),
    )
    await pager.getByRole("button", { name: "Next" }).click()
    await expect(pager).toContainText(`2 / ${pages}`)
    await expect(names(page)).toHaveText(
      owned
        .slice(20, 40)
        .filter((n) => n !== hidden)
        .map((n) => coinDisplayName(asset(n))),
    )
  })
}

for (const { remaining, moveFocus, unopened } of [
  { remaining: 20, moveFocus: false, unopened: true },
  { remaining: 40, moveFocus: false, unopened: true },
  { remaining: 20, moveFocus: true, unopened: true },
  { remaining: 40, moveFocus: false, unopened: false },
]) {
  test(`Profile keeps keyboard focus when a transfer removes the requested page (${remaining}, moved=${moveFocus}, unopened=${unopened})`, async ({
    page,
  }) => {
    const held = Array.from({ length: remaining }, (_, i) => i + 1)
    await profileFixture(page, { serials: [...held, remaining + 1, serial], unopened })
    await signIn(page)
    const next = coins(page).getByRole("button", { name: "Next" })
    const previous = coins(page).getByRole("button", { name: "Previous" })
    const tab = page.locator("input[value=coins]")
    const account = page.locator(".account-trigger")
    if (remaining === 40) {
      await next.click()
      await expect(names(page)).toHaveText(held.slice(20).map((n) => coinDisplayName(asset(n))))
    }
    await expect(next).toBeEnabled()
    const gate = Promise.withResolvers<void>()
    await page.route("**/api/v3/inventory?*owner=*", async (route) => {
      await gate.promise
      const requested = Number(new URL(route.request().url()).searchParams.get("page"))
      await route.fulfill({
        json: {
          index: { indexedSlot: indexSlot + 1 },
          pages: remaining / 20,
          total: remaining,
          items: held.slice((requested - 1) * 20, requested * 20).map((serial) => ({ serial })),
        },
      })
    })
    try {
      if (!unopened) await next.scrollIntoViewIfNeeded()
      await next.focus()
      const before = await page.evaluate(() => window.scrollY)
      await next.press("Enter")
      await expect(tab).toBeFocused()
      if (!unopened) {
        const waiting = await page.evaluate(
          () =>
            new Promise<number>((resolve) => requestAnimationFrame(() => resolve(window.scrollY))),
        )
        expect(
          Math.abs(waiting - before),
          `Scroll while waiting: ${before} → ${waiting}px`,
        ).toBeLessThan(2)
      }
      if (moveFocus) await account.focus()
    } finally {
      gate.resolve()
    }
    await expect(names(page)).toHaveText(held.slice(-20).map((n) => coinDisplayName(asset(n))))
    if (remaining === 20) await expect(next).toHaveCount(0)
    else await expect(next).toBeDisabled()
    await expect(moveFocus ? account : remaining === 40 ? previous : tab).toBeFocused()
  })
}

test("Profile lets a failed last-page check be retried", async ({ page }) => {
  const reads = ownedPages(page)
  const gate = Promise.withResolvers<void>()
  await profileFixture(page, { serials: [...firstPage, 21] })
  await page.route(
    "**/api/v3/inventory?page=2&*owner=*",
    async (route) => {
      await gate.promise
      await route.fulfill({ status: 503 })
    },
    { times: 1 },
  )
  await signIn(page)
  try {
    await expect.poll(() => reads).toEqual([1, 2])
    await expect(coins(page).getByRole("status")).toBeAttached()
    await expect(coins(page).getByRole("button", { name: "Next" })).toHaveCount(0)
  } finally {
    gate.resolve()
  }
  await expect(coins(page).getByRole("alert")).toBeVisible()
  await coins(page).getByRole("button", { name: "Try again" }).click()
  await coins(page).getByRole("button", { name: "Next" }).click()
  await expect(names(page)).toHaveText([coinDisplayName(asset(21))])
  expect(reads).toEqual([1, 2, 1, 2])
})

for (const change of ["slot", "added", "removed", "persistent", "unavailable"] as const) {
  test(`Profile keeps checked coins and focus when a last-page check changes (${change})`, async ({
    page,
  }) => {
    const reads = ownedPages(page)
    const { writes } = await profileFixture(page)
    const labels = firstPage.map((id) => coinDisplayName(asset(id)))
    const settled = [...firstPage, ...(change === "added" ? [21] : []), serial]
    if (change === "removed") settled.pop()
    let checks = 0
    await page.route("**/api/v3/inventory?*owner=*", (route) => {
      const requested = Number(new URL(route.request().url()).searchParams.get("page"))
      const attempt = ++checks
      const racing = attempt === 3 || (change === "persistent" && attempt === 5)
      if (racing && change === "unavailable") return route.fulfill({ status: 503 })
      const owned = attempt === 1 ? firstPage : attempt === 2 ? [...firstPage, serial] : settled
      const slot = indexSlot + (racing && (change === "slot" || change === "persistent") ? 2 : 1)
      return route.fulfill({
        json: {
          index: { indexedSlot: slot, running: attempt === 1 },
          pages: Math.ceil(owned.length / 20),
          total: owned.length,
          items: owned.slice((requested - 1) * 20, requested * 20).map((serial) => ({ serial })),
        },
      })
    })
    await page.clock.install()
    await signIn(page)
    await expect(names(page)).toHaveText(labels)
    await cards(page).first().focus()
    await coins(page).evaluate((panel) => {
      const alerts: string[] = []
      Object.assign(window, { coinAlerts: alerts })
      new MutationObserver(() => {
        const alert = panel.querySelector("[role=alert]")
        if (alert) alerts.push(alert.textContent ?? "")
      }).observe(panel, { childList: true, subtree: true })
    })
    const retried = change !== "unavailable"
    const firstReads = [
      1,
      1,
      2,
      ...(retried ? [1] : []),
      ...(change === "slot" || change === "persistent" ? [2] : []),
    ]
    await page.clock.fastForward(10_100)
    await expect.poll(() => reads, { timeout: 3500 }).toEqual(firstReads)
    const next = coins(page).getByRole("button", { name: "Next" })
    if (change === "added") await expect(next).toBeEnabled()
    else await expect(next).toHaveCount(0)
    await expect(names(page)).toHaveText(labels)
    await expect(cards(page).first()).toBeFocused()
    await expect(coins(page).getByRole("alert")).toHaveCount(0)
    await page.clock.runFor(500)
    expect(reads).toEqual(firstReads)
    if (change === "persistent" || change === "unavailable") {
      await page.clock.fastForward(10_100)
      await expect.poll(() => reads).toEqual([...firstReads, 1, 2])
      await page.clock.runFor(500)
      await expect(cards(page).first()).toBeFocused()
      await expect(next).toHaveCount(0)
    }
    expect(
      await page.evaluate(() => (window as Window & { coinAlerts?: string[] }).coinAlerts),
    ).toEqual([])
    expect(writes).toEqual([])
  })
}

test("Profile stops a repeatedly changing first last-page check at four reads", async ({
  page,
}) => {
  const reads = ownedPages(page)
  await profileFixture(page)
  await page.route("**/api/v3/inventory?*owner=*", (route) => {
    const requested = Number(new URL(route.request().url()).searchParams.get("page"))
    return route.fulfill({
      json: {
        index: { indexedSlot: indexSlot + requested, running: true },
        pages: 2,
        total: 21,
        items: (requested === 1 ? firstPage : [serial]).map((serial) => ({ serial })),
      },
    })
  })
  await page.clock.install()
  await signIn(page)
  await expect(coins(page).getByRole("alert")).toBeVisible()
  await expect(pack(page)).toBeVisible()
  await expect(coins(page).getByRole("button", { name: "Next" })).toHaveCount(0)
  await expect(cards(page)).toHaveCount(0)
  await page.clock.fastForward(10_100)
  expect(reads).toEqual([1, 2, 1, 2])
})

test("Profile counts a page lost during refresh toward the four ownership reads", async ({
  page,
}) => {
  const reads = ownedPages(page)
  await profileFixture(page)
  let responses = 0
  await page.route("**/api/v3/inventory?*owner=*", (route) => {
    const requested = Number(new URL(route.request().url()).searchParams.get("page"))
    const count = ++responses
    const owned =
      count < 3 ? [...firstPage, 21, serial] : count === 3 ? firstPage : [...firstPage, serial]
    return route.fulfill({
      json: {
        index: { indexedSlot: indexSlot + (count >= 5 ? 2 : 1), running: count === 2 },
        pages: Math.ceil(owned.length / 20),
        total: owned.length,
        items: owned.slice((requested - 1) * 20, requested * 20).map((serial) => ({ serial })),
      },
    })
  })
  await page.clock.install()
  await signIn(page)
  await coins(page).getByRole("button", { name: "Next" }).click()
  await expect(names(page)).toHaveText([coinDisplayName(asset(21))])
  await page.clock.fastForward(10_100)
  await expect(coins(page).getByRole("alert")).toBeVisible({ timeout: 3500 })
  await expect(coins(page).getByRole("button", { name: "Next" })).toHaveCount(0)
  expect(reads).toEqual([1, 2, 2, 1, 2, 1])
})

test("Profile reads the empty portfolio only on page one", async ({ page }) => {
  const reads = ownedPages(page)
  const { operations } = await profileFixture(page, { unopened: false, serials: [] })
  await page.clock.install()
  await signIn(page)
  await expect(coins(page).getByText("No coins yet")).toBeVisible()
  await expect(coins(page).getByRole("navigation", { name: "Coin pages" })).toHaveCount(0)
  await page.clock.fastForward(10_100)
  expect(reads).toEqual([1])
  expect(operations.filter(({ method }) => method === "getAccountInfo")).toEqual([])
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

test("Profile keeps checked cards and focus while owned inventory refreshes", async ({
  page,
}, info) => {
  const { open, writes } = await profileFixture(page, { saved: false })
  const pending = await ticketAccount("pending")
  const won = await ticketAccount("won")
  const waits = Array.from({ length: 3 }, () => Promise.withResolvers<void>())
  const owned = [1, 2]
  const labels = owned.map((serial) => coinDisplayName(asset(serial)))
  let inventory = 0
  let ticket = 0
  await page.route("**/api/v3/inventory?*owner=*", (route) => {
    const count = ++inventory
    const serials = count === 3 ? [...owned, serial] : owned
    return route.fulfill({
      json: {
        index: { indexedSlot: indexSlot + count, running: count < 3 },
        pages: 1,
        total: serials.length,
        items: serials.map((serial) => ({ serial })),
      },
    })
  })
  await page.route(clusters.devnet.rpc, async (route) => {
    const { id, method, params } = route.request().postDataJSON()
    if (method !== "getAccountInfo" || params[0] !== open.ticket) return route.fallback()
    const count = ++ticket
    await waits[count - 1].promise
    return route.fulfill({
      json: {
        jsonrpc: "2.0",
        id,
        result: { context: { slot: indexSlot + count }, value: count === 3 ? won : pending },
      },
    })
  })
  await page.clock.install()
  try {
    waits[0].resolve()
    await signIn(page)
    await expect(names(page)).toHaveText(labels)
    await cards(page).first().focus()
    const focused = await cards(page).first().elementHandle()
    for (const count of [2, 3]) {
      await page.clock.fastForward(10_100)
      await expect.poll(() => ticket).toBe(count)
      await expect(coins(page).getByRole("status")).toHaveCount(0, { timeout: 2_000 })
      await expect(names(page)).toHaveText(labels)
      await expect(cards(page).first()).toBeFocused()
      if (count === 3) {
        await info.attach("checked-coins-during-refresh", {
          body: await coins(page).screenshot({ animations: "disabled" }),
          contentType: "image/png",
        })
      }
      const read = page.waitForResponse(clusters.devnet.rpc)
      waits[count - 1].resolve()
      await (await read).finished()
      await page.clock.runFor(300)
      await expect(names(page)).toHaveText(labels)
      await expect(cards(page).first()).toBeFocused()
      expect(await focused.evaluate((card) => card.isConnected)).toBe(true)
    }
    expect(writes).toEqual([])
  } finally {
    for (const wait of waits) wait.resolve()
  }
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

for (const trigger of ["inventory read", "another tab", "restored page"] as const) {
  for (const state of ["checked", "loading", "error"] as const) {
    test(`Profile keeps ${state} coins until the same ticket is confirmed by ${trigger}`, async ({
      page,
      context,
    }, info) => {
      const { open, writes } = await profileFixture(page, { saved: false, state: "pending" })
      const coinsHeld = [1, 2]
      const labels = coinsHeld.map((item) => coinDisplayName(asset(item)))
      const inventory = Promise.withResolvers<void>()
      const ticket = Promise.withResolvers<void>()
      const won = await ticketAccount("won")
      const key = purchaseKey(firstWallet)
      let inventories = 0
      let reads = 0
      await page.addInitScript(
        ({ hidden, key }) => {
          window.addEventListener("storage", (event) => {
            if (event.key === key) document.documentElement.dataset.purchaseUpdated = "true"
          })
          new MutationObserver(() => {
            if (document.querySelector("#p-coins")?.textContent?.includes(hidden))
              document.documentElement.dataset.coinExposed = "true"
          }).observe(document, { childList: true, subtree: true })
        },
        { hidden: target, key },
      )
      await page.route("**/api/v3/inventory?*owner=*", async (route) => {
        const initial = ++inventories === 1 && state !== "loading"
        if (!initial) await inventory.promise
        const items = initial ? coinsHeld : [...coinsHeld, serial]
        await route.fulfill({
          json: {
            index: { indexedSlot: initial ? indexSlot : indexSlot + 1, running: initial },
            pages: 1,
            total: items.length,
            items: items.map((serial) => ({ serial })),
          },
        })
      })
      await page.route(clusters.devnet.rpc, async (route) => {
        const { id, method, params } = route.request().postDataJSON()
        if (method !== "getAccountInfo" || params[0] !== open.ticket) return route.fallback()
        reads++
        if (params[1].minContextSlot === indexSlot)
          return state === "error" ? route.fulfill({ status: 503 }) : route.fallback()
        await ticket.promise
        return route.fulfill({
          json: { jsonrpc: "2.0", id, result: { context: { slot: indexSlot + 1 }, value: won } },
        })
      })
      await page.clock.install()
      try {
        await signIn(page)
        if (state === "checked") {
          await expect(names(page)).toHaveText(labels)
        } else if (state === "loading") {
          await expect(coins(page).getByRole("status")).toBeAttached()
          await expect.poll(() => inventories).toBe(1)
        } else await expect(coins(page).getByRole("alert")).toBeVisible()
        const kept = state === "checked" ? await cards(page).elementHandles() : []
        const message =
          state === "checked"
            ? null
            : await coins(page)
                .getByRole(state === "loading" ? "status" : "alert")
                .elementHandle()
        const other = trigger === "another tab" ? await context.newPage() : null
        if (other) await other.goto("/gacha/pack.webp")
        await page.bringToFront()
        if (state === "checked") {
          await cards(page).first().focus()
          await page.clock.fastForward(10_100)
          await expect.poll(() => inventories).toBe(2)
        }
        if (state === "error") {
          await page.clock.fastForward(10_100)
          expect(inventories).toBe(1)
          if (trigger === "inventory read")
            await coins(page).getByRole("button", { name: "Try again" }).click()
        }
        if (other) {
          await updatePurchase(other, false)
          await expect(page.locator("html")).toHaveAttribute("data-purchase-updated", "true")
        } else if (trigger === "restored page") {
          await updatePurchase(page, false)
          await page.evaluate(() =>
            window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })),
          )
        } else {
          inventory.resolve()
          await expect.poll(() => reads).toBe(state === "loading" ? 1 : 2)
        }
        if (state === "checked") {
          await expect(names(page)).toHaveText(labels, { timeout: 2_000 })
          await expect(cards(page).first()).toBeFocused()
          if (trigger === "another tab") {
            await info.attach("same-ticket-result-during-refresh", {
              body: await coins(page).screenshot({ animations: "disabled" }),
              contentType: "image/png",
            })
          }
        } else {
          await expect(cards(page)).toHaveCount(0)
          expect(await message?.evaluate((node) => node.isConnected)).toBe(true)
        }
        await expect(pack(page)).toBeVisible()
        const response = page.waitForResponse((response) => {
          const url = new URL(response.url())
          return trigger === "inventory read"
            ? url.href === new URL(clusters.devnet.rpc).href &&
                response.request().postDataJSON().method === "getAccountInfo"
            : url.pathname === "/api/v3/inventory" && url.searchParams.has("owner")
        })
        inventory.resolve()
        ticket.resolve()
        await (await response).finished()
        await expect.poll(() => inventories).toBe(state === "loading" ? 1 : 2)
        await page.clock.runFor(300)
        await expect(names(page)).toHaveText(labels)
        await expect(page.locator("html")).not.toHaveAttribute("data-coin-exposed", "true")
        if (state === "checked") {
          for (const card of kept)
            expect(await card.evaluate((node) => node.isConnected)).toBe(true)
          await expect(cards(page).first()).toBeFocused()
        }
        expect(reads).toBe(Number(state !== "loading") + Number(trigger === "inventory read"))
        expect(writes).toEqual([])
      } finally {
        inventory.resolve()
        ticket.resolve()
      }
    })
  }
}

test("Profile takes away only the card identified by a result saved in another tab", async ({
  page,
  context,
}) => {
  const { writes } = await profileFixture(page, {
    saved: false,
    state: "pending",
    serials: [1, 2, serial],
  })
  const gate = Promise.withResolvers<void>()
  await page.clock.install()
  await signIn(page)
  await expect(cards(page)).toHaveCount(3)
  const other = await context.newPage()
  await other.goto("/gacha/pack.webp")
  await page.bringToFront()
  await cards(page).first().focus()
  const held = await cards(page).first().elementHandle()
  await page.clock.fastForward(10_100)
  await page.route("**/api/v3/inventory?*owner=*", async (route) => {
    await gate.promise
    await route.fallback()
  })
  try {
    await updatePurchase(other, false)
    await expect(names(page)).toHaveText([coinDisplayName(asset(1)), coinDisplayName(asset(2))])
    expect(await held.evaluate((card) => card.isConnected)).toBe(true)
    await expect(cards(page).first()).toBeFocused()
    expect(writes).toEqual([])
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
