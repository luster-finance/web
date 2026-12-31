import { expect, type Locator, type Page } from "@playwright/test"

import { fixtureWallet } from "../scripts/design-review/data"
import { clusters } from "../src/clusters"
import type { Events } from "../src/v3/types"
import { price, serve } from "./draw-chain"
import { installPausedClock } from "./paused-clock"
import { markDocument } from "./same-document"
import { purchaseKey, savedPurchase, savePurchases } from "./saved-purchase"
import { test } from "./test"

type Row = Events["items"][number]
const action = (page: Page) => page.locator("#m-action")
const pack = (page: Page) => page.getByRole("dialog", { name: "Open your pack" })
const see = (page: Page) => page.getByRole("button", { name: "See it" })
const coin = (page: Page) => page.getByRole("region", { name: "Draw result" })
const row = (page: Page, signature: string) =>
  page.locator(`#m-recent li[data-signature="${signature}"]`)
const pull = (signature: string, slot: number, serial: number): Row => ({
  signature,
  slot,
  serials: [serial],
  kind: "settle",
  ok: true,
  blockTime: null,
})
const admitted = (signature: string, slot: number): Row => ({
  ...pull(signature, slot, 1),
  serials: [],
  kind: "request",
})

async function index(page: Page, rows: () => Row[], running: boolean | (() => boolean) = true) {
  await page.route("**/api/v3/events?**", (route) =>
    route.fulfill({ json: { items: rows(), pages: 1 } }),
  )
  await page.route("**/api/v3/inventory?**", (route) =>
    route.fulfill({
      json: {
        index: {
          running: typeof running === "function" ? running() : running,
          pool: {
            seeded: 100,
            pending: 0,
            availableSerials: Array.from({ length: 100 }, (_, i) => i + 1),
          },
        },
      },
    }),
  )
  await page.route("**/api/v3/refresh?**", (route) =>
    route.fulfill({ json: { result: { indexedSlot: 1 } } }),
  )
}

async function connect(page: Page) {
  await page.goto("/?lang=en&signer=injected")
  await page.locator(".account button").click()
  await expect(page.locator(".account-trigger")).toBeVisible()
  await expect(action(page).locator(".network-cost .sk")).toHaveCount(0)
}

async function waitOnPage(page: Page, paused = false) {
  await pack(page).getByRole("button", { name: "Skip" }).click()
  if (paused) await page.clock.runFor(50)
  await expect(pack(page)).toHaveAttribute("data-phase", "wait")
  await page.clock.fastForward(10_100)
  await pack(page).getByRole("button", { name: "Close", exact: true }).click()
  await expect(pack(page)).toHaveCount(0)
}

for (const timing of ["index first", "result first", "refund"] as const) {
  test(`recent pulls wait for the buyer's result and then let other draws through (${timing})`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" })
    const { chain, control, signed } = await serve(page)
    const original = pull("existing-draw", chain.slot() - 5, 100)
    let rows = [original]
    await index(page, () => rows)
    const paused = timing !== "result first"
    if (paused) await installPausedClock(page)
    else await page.clock.install()
    const firstPool = poolResponse(page)
    await connect(page)
    expect(await (await firstPool).finished()).toBeNull()
    await expect(row(page, original.signature)).toHaveCount(1)
    await action(page).getByRole("button").click()
    await expect.poll(() => chain.calls.sent).toBe(1)
    const purchaseSlot = chain.slot()
    const key = purchaseKey(chain.wallet.publicKey.toBase58())
    const purchaseSignature = await page.evaluate(
      (key) => JSON.parse(localStorage.getItem(key)!).open.signature as string,
      key,
    )
    const secondPool = paused ? poolResponse(page) : undefined
    await waitOnPage(page, paused)
    if (secondPool) expect(await (await secondPool).finished()).toBeNull()
    const earlier = pull("older-indexed-late", purchaseSlot - 1, 99)
    const sameSlot = pull("same-slot", purchaseSlot, 98)
    const later = pull("other-newer-draw", purchaseSlot + 1, 97)
    const request = admitted(purchaseSignature, purchaseSlot)
    if (timing !== "result first") control.silent.add("getMultipleAccounts")
    const won = timing === "refund" ? undefined : await chain.settle()
    const own = won ? pull(won.signature, chain.slot(), won.position) : undefined
    if (timing === "result first") await expect(see(page)).toBeVisible()
    rows = [...(own ? [own] : []), later, sameSlot, request, earlier, original]
    const returned = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/v3/events" && response.ok(),
    )
    await page.clock.fastForward(10_100)
    expect(await (await returned).finished()).toBeNull()
    await expect(row(page, earlier.signature)).toHaveCount(1)
    if (timing !== "result first") {
      console.info("mock operations", { signatures: signed.length, purchases: chain.calls.sent })
      await expect(row(page, original.signature)).toHaveCount(1)
      await expect(row(page, later.signature)).toHaveCount(0, { timeout: 500 })
      await expect(row(page, sameSlot.signature)).toHaveCount(0, { timeout: 500 })
      if (own) await expect(row(page, own.signature)).toHaveCount(0, { timeout: 500 })
      control.silent.clear()
      if (timing === "refund") {
        await chain.refund()
        await chain.claim()
      }
      const ticketRead = page.waitForResponse(
        (response) =>
          response.url().startsWith(clusters.devnet.rpc) &&
          response.request().method() === "POST" &&
          response.request().postDataJSON()?.method === "getMultipleAccounts",
      )
      // Let the deliberately silent read expire and the next scheduled read reach the fixture.
      await page.clock.runFor(19_000)
      expect(await (await ticketRead).finished()).toBeNull()
    }
    await expect(row(page, later.signature)).toHaveCount(1)
    await expect(row(page, sameSlot.signature)).toHaveCount(1)
    if (own) {
      await expect(see(page)).toBeVisible()
      await expect(row(page, own.signature)).toHaveCount(0, { timeout: 500 })
      await see(page).click()
      await expect(coin(page)).toBeVisible()
      await expect(row(page, own.signature)).toHaveCount(1)
    } else {
      await expect(page.locator(".operation-toast")).toContainText("SOL returned")
    }
    recordRecentOperations(control, signed.length, chain.calls.sent, 1)
  })
}

test("recent pulls stay covered during wallet restoration and release when another tab shows the coin", async ({
  page,
  context,
}) => {
  test.skip(!process.env.DRAW_ACCOUNT_E2E, "Requires the isolated draw-account fixture")
  await page.emulateMedia({ reducedMotion: "reduce" })
  const { chain, signed } = await serve(page, undefined, { injectSigner: false })
  const open = await chain.startLegacy(price)
  const address = chain.wallet.publicKey.toBase58()
  const won = await chain.settle()
  const saved = savedPurchase(address, {
    ...open,
    serial: won.position,
    signature: won.signature,
    purchaseSignature: open.signature,
  })
  const another = pull("other-draw-after-reload", chain.slot() - 1, 100)
  await index(page, () => [pull(won.signature, chain.slot(), won.position), another])
  await savePurchases(page, address, [saved], [], open)
  await page.addInitScript((address) => {
    localStorage.setItem(
      "privy:draw-account-fixture",
      JSON.stringify({ id: "pack-buyer", address }),
    )
    sessionStorage.setItem("draw-account-delay-session", "1")
  }, address)

  await page.clock.install()
  await page.goto("/?lang=en")
  await page.reload()
  await expect(page.locator("html")).toHaveAttribute("data-draw-account-started", "true")
  await page.clock.runFor(500)
  await expect(page.locator("#m-recent .sk")).toHaveCount(6, { timeout: 500 })
  await expect(row(page, won.signature)).toHaveCount(0)
  await page.clock.fastForward(12_100)
  await expect(page.locator("#m-recent .pull-note")).toHaveText("Recent pulls unavailable.")
  await expect(row(page, won.signature)).toHaveCount(0)
  await page.evaluate(() => window.dispatchEvent(new Event("draw-account-test-changed")))
  await expect(page.locator(".account-trigger")).toBeVisible()
  await expect(row(page, another.signature)).toHaveCount(1)
  await expect(row(page, won.signature)).toHaveCount(0)

  const other = await context.newPage()
  const second = await serve(other, chain, { injectSigner: false })
  await other.goto("/?lang=en")
  await pack(other).getByRole("button", { name: "Skip" }).click()
  await expect(coin(other)).toBeVisible()
  await expect(row(page, won.signature)).toHaveCount(1)
  console.info("mock operations", {
    signatures: signed.length + second.signed.length,
    purchases: chain.calls.sent,
  })
  expect([signed.length + second.signed.length, chain.calls.sent]).toEqual([0, 0])
  await other.close()
})

test("wallet restoration timeout and a signed-out decision both release the public recent pulls", async ({
  page,
}) => {
  test.skip(!process.env.DRAW_ACCOUNT_E2E, "Requires the isolated draw-account fixture")
  const { chain, signed } = await serve(page, undefined, { injectSigner: false })
  const publicPull = pull("public-pull", 15, 1)
  await index(page, () => [publicPull])
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.clock.install()
  await page.addInitScript(() => {
    localStorage.setItem(
      "privy:draw-account-fixture",
      JSON.stringify({ id: "restoring", address: null }),
    )
    sessionStorage.setItem("draw-account-delay-session", "1")
  })

  for (const reason of ["signed out", "timeout"] as const) {
    const history = page.waitForResponse("**/api/v3/events?**")
    await page.goto("/?lang=en")
    await history
    await expect(page.locator("html")).toHaveAttribute("data-draw-account-started", "true")
    await expect(row(page, publicPull.signature)).toHaveCount(1)
    if (reason === "signed out") {
      await page.evaluate(() => {
        localStorage.removeItem("privy:draw-account-fixture")
        window.dispatchEvent(new Event("draw-account-test-changed"))
      })
    } else {
      await page.clock.fastForward(12_100)
    }
    await expect(row(page, publicPull.signature)).toHaveCount(1)
    if (reason === "timeout") {
      await page.evaluate((address) => {
        localStorage.setItem(
          "privy:draw-account-fixture",
          JSON.stringify({ id: "restoring", address }),
        )
        window.dispatchEvent(new Event("draw-account-test-changed"))
      }, chain.wallet.publicKey.toBase58())
      await expect(page.locator(".account-trigger")).toBeVisible()
      await expect(row(page, publicPull.signature)).toHaveCount(1)
    }
  }
  console.info("mock operations", { signatures: signed.length, purchases: chain.calls.sent })
  expect([signed.length, chain.calls.sent]).toEqual([0, 0])
})

test("wallet restoration remembers the purchase request slot across index reads", async ({
  page,
}) => {
  test.skip(!process.env.DRAW_ACCOUNT_E2E, "Requires the isolated draw-account fixture")
  await page.emulateMedia({ reducedMotion: "reduce" })
  const { chain, control, signed } = await serve(page, undefined, { injectSigner: false })
  const open = await chain.startLegacy(price)
  const address = chain.wallet.publicKey.toBase58()
  const slot = chain.slot()
  const other = Array.from({ length: 8 }, (_, i) => pull(`earlier-${i}`, slot - i - 1, i + 1))
  const pages: number[] = []
  let includeRequest = true
  control.silent.add("getMultipleAccounts")
  await index(page, () => other)
  await page.route("**/api/v3/events?**", (route) => {
    const pageNumber = Number(new URL(route.request().url()).searchParams.get("page"))
    pages.push(pageNumber)
    const items = pageNumber === 1 ? other : includeRequest ? [admitted(open.signature, slot)] : []
    return route.fulfill({ json: { items, pages: 3 } })
  })
  await savePurchases(page, address, [], [], open)
  await page.addInitScript((address) => {
    localStorage.setItem("privy:draw-account-fixture", JSON.stringify({ id: "A", address }))
  }, address)
  await page.clock.install()
  await page.goto("/?lang=en")
  await waitOnPage(page)
  await expect.poll(() => pages).toContain(2)
  await expect(page.locator("#m-recent li[data-signature]")).toHaveCount(8)
  includeRequest = false
  pages.length = 0
  await page.clock.fastForward(10_500)
  await expect.poll(() => pages).toContain(1)
  await page.clock.runFor(500)
  expect(pages).not.toContain(2)
  await expect(page.locator("#m-recent li[data-signature]")).toHaveCount(8)
  expect([signed.length, chain.calls.sent]).toEqual([0, 0])
})

for (const failure of ["startup timeout", "SDK chunk unavailable"] as const) {
  for (const unopened of [true, false]) {
    test(`wallet restoration after ${failure} (${unopened ? "unopened" : "no unopened"} purchase)`, async ({
      page,
    }) => {
      test.skip(!process.env.DRAW_ACCOUNT_E2E, "Requires the isolated draw-account fixture")
      await page.emulateMedia({ reducedMotion: "reduce" })
      const { chain, signed } = await serve(page, undefined, { injectSigner: false })
      const open = await chain.startLegacy(price)
      const address = chain.wallet.publicKey.toBase58()
      const won = await chain.settle()
      const mine = pull(won.signature, chain.slot(), won.position)
      const other = pull("public-after-sdk-failure", chain.slot() - 1, 100)
      await index(page, () => [mine, other])
      const saved = savedPurchase(address, {
        ...open,
        serial: won.position,
        signature: won.signature,
        purchaseSignature: open.signature,
      })
      await savePurchases(page, address, [saved], [], unopened ? open : undefined)
      await page.addInitScript(
        ({ address, failure }) => {
          localStorage.setItem("privy:draw-account-fixture", JSON.stringify({ id: "A", address }))
          if (failure === "startup timeout") sessionStorage.setItem("draw-account-delay-sdk", "1")
        },
        { address, failure },
      )
      const scripts = "**/_next/static/chunks/*.js"
      let rejectedChunk = false
      if (failure === "SDK chunk unavailable") {
        await page.route(scripts, async (route) => {
          const response = await route.fetch()
          if ((await response.text()).includes("draw-account-test-changed")) {
            rejectedChunk = true
            return route.fulfill({ status: 503, body: "Fixture temporarily unavailable" })
          }
          return route.fulfill({ response })
        })
      }
      await page.clock.install()
      await page.goto("/?lang=en")
      if (failure === "startup timeout") {
        await expect(page.locator("html")).toHaveAttribute("data-draw-account-sdk-waiting", "true")
        if (unopened) await expect(page.locator("#m-recent .sk")).toHaveCount(6)
        else await expect(row(page, other.signature)).toHaveCount(1)
        await page.clock.fastForward(12_100)
      }
      const signIn = page.locator(".account .sign-in")
      await expect(signIn).toBeVisible({ timeout: 3000 })
      expect(rejectedChunk).toBe(failure === "SDK chunk unavailable")
      if (unopened) {
        await expect(page.locator("#m-recent .pull-note")).toHaveText("Recent pulls unavailable.")
        await expect(row(page, mine.signature)).toHaveCount(0)
        await expect(row(page, other.signature)).toHaveCount(0)
      } else {
        await expect(row(page, mine.signature)).toHaveCount(1)
        await expect(row(page, other.signature)).toHaveCount(1)
      }
      if (failure === "startup timeout") {
        await signIn.click()
      } else {
        await page.unroute(scripts)
        await page.reload()
      }
      await expect(page.locator(".account-trigger")).toBeVisible()
      await expect(row(page, other.signature)).toHaveCount(1)
      await expect(row(page, mine.signature)).toHaveCount(unopened ? 0 : 1)
      console.info("mock operations", { signatures: signed.length, purchases: chain.calls.sent })
      expect([signed.length, chain.calls.sent]).toEqual([0, 0])
    })
  }
}

for (const timing of ["initial address wait", "same account loses its address"] as const) {
  for (const unopened of [true, false]) {
    test(`wallet restoration during ${timing} (${unopened ? "unopened" : "no unopened"} purchase)`, async ({
      page,
    }) => {
      test.skip(!process.env.DRAW_ACCOUNT_E2E, "Requires the isolated draw-account fixture")
      await page.emulateMedia({ reducedMotion: "reduce" })
      const { chain, control, signed } = await serve(page, undefined, { injectSigner: false })
      const open = await chain.startLegacy(price)
      const address = chain.wallet.publicKey.toBase58()
      const won = await chain.settle()
      const mine = pull(won.signature, chain.slot(), won.position)
      const other = pull("other-before-request", chain.slot() - 2, 100)
      await index(page, () => [mine, admitted(open.signature, chain.slot() - 1), other])
      if (unopened) {
        control.silent.add("getMultipleAccounts")
        await savePurchases(page, address, [], [], open)
      }
      const buyer = { id: "pack-buyer", address }
      const initial = timing === "initial address wait" ? { ...buyer, address: null } : buyer
      await page.addInitScript((buyer) => {
        localStorage.setItem("privy:draw-account-fixture", JSON.stringify(buyer))
      }, initial)
      const update = (next: { id: string; address: string | null } | null) =>
        page.evaluate((next) => {
          if (next) localStorage.setItem("privy:draw-account-fixture", JSON.stringify(next))
          else localStorage.removeItem("privy:draw-account-fixture")
          window.dispatchEvent(new Event("draw-account-test-changed"))
        }, next)

      await page.clock.install()
      const read = page.waitForResponse("**/api/v3/events?**")
      await page.goto("/?lang=en")
      await read
      const session = page.locator("html")
      await expect(session).toHaveAttribute("data-session", "in")
      if (timing === "same account loses its address") {
        if (unopened) {
          await waitOnPage(page)
          control.silent.clear()
          await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
          await page.clock.fastForward(46_000)
          await page.clock.runFor(500)
          await page.clock.fastForward(10_000)
          await expect(see(page)).toBeVisible()
          await expect(row(page, mine.signature)).toHaveCount(0)
        } else {
          await expect(row(page, mine.signature)).toHaveCount(1)
        }
        await update({ ...buyer, address: null })
      }

      const note = page.locator("#m-recent .pull-note")
      await expect(session).toHaveAttribute("data-session", "in")
      if (unopened) {
        await expect(note).toHaveText("Recent pulls unavailable.", { timeout: 1500 })
        await expect(row(page, mine.signature)).toHaveCount(0)
        await expect(row(page, other.signature)).toHaveCount(0)
      } else {
        await expect(row(page, mine.signature)).toHaveCount(1)
        await expect(row(page, other.signature)).toHaveCount(1)
      }

      await page.clock.fastForward(12_500)
      await expect(row(page, mine.signature)).toHaveCount(unopened ? 0 : 1)
      await update(buyer)
      await expect(page.locator(".account-trigger")).toBeVisible()
      await expect(row(page, other.signature)).toHaveCount(1)
      await expect(row(page, mine.signature)).toHaveCount(unopened ? 0 : 1)

      if (unopened && timing === "initial address wait") {
        // A different signed-in visitor with no wallet cannot identify the record from the previous buyer.
        await update({ id: "walletless-visitor", address: null })
        await expect(session).toHaveAttribute("data-session", "in")
        await expect(note).toHaveText("Recent pulls unavailable.")
        await page.clock.fastForward(3_600_000)
        await expect(note).toHaveText("Recent pulls unavailable.")
        await update(null)
        await expect(session).toHaveAttribute("data-session", "out")
        await expect(row(page, mine.signature)).toHaveCount(1)
        await expect(row(page, other.signature)).toHaveCount(1)
      }

      console.info("mock operations", { signatures: signed.length, purchases: chain.calls.sent })
      expect([signed.length, chain.calls.sent]).toEqual([0, 0])
    })
  }
}

test("the public pulls show when storage is inaccessible and wallet restoration is slow", async ({
  page,
}) => {
  test.skip(!process.env.DRAW_ACCOUNT_E2E, "Requires the isolated draw-account fixture")
  await page.emulateMedia({ reducedMotion: "reduce" })
  const { chain, signed } = await serve(page, undefined, { injectSigner: false })
  const rows = Array.from({ length: 8 }, (_, i) => pull(`public-${i}`, 100 - i, i + 1))
  await index(page, () => rows)
  await page.addInitScript(() => {
    sessionStorage.setItem("draw-account-delay-session", "1")
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new DOMException("Storage unavailable", "SecurityError")
      },
    })
  })
  await page.clock.install()
  await page.goto("/?lang=en")
  await expect(page.locator("html")).toHaveAttribute("data-draw-account-started", "true")
  const recent = page.locator("#m-recent li[data-signature]")
  await expect(recent).toHaveCount(8)
  await page.clock.fastForward(12_500)
  await expect(recent).toHaveCount(8)
  await expect(page.locator("#m-recent .sk")).toHaveCount(0)
  expect([signed.length, chain.calls.sent]).toEqual([0, 0])
})

for (const focused of [false, true]) {
  test(`new public pulls preserve the ticker while ${focused ? "a card has focus" : "it is moving"}`, async ({
    page,
  }) => {
    test.skip(!process.env.DRAW_ACCOUNT_E2E, "Requires the isolated draw-account fixture")
    await page.emulateMedia({ reducedMotion: "no-preference" })
    const { chain, control, signed } = await serve(page, undefined, { injectSigner: false })
    const open = await chain.startLegacy(price)
    const address = chain.wallet.publicKey.toBase58()
    const won = await chain.settle()
    const mine = pull(won.signature, chain.slot(), won.position)
    control.silent.add("getMultipleAccounts")
    const older = Array.from({ length: 8 }, (_, i) =>
      pull(`earlier-${i}`, chain.slot() - 25 - i, 80 + i),
    )
    let rows = [mine, admitted(open.signature, chain.slot() - 1), ...older]
    await index(page, () => rows)
    await savePurchases(page, address, [], [], open)
    await page.addInitScript((address) => {
      localStorage.setItem("privy:draw-account-fixture", JSON.stringify({ id: "A", address }))
    }, address)
    await page.clock.install()
    await page.goto("/?lang=en")
    await waitOnPage(page)
    control.silent.clear()
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
    await page.clock.fastForward(46_000)
    await page.clock.runFor(500)
    await page.clock.fastForward(10_000)
    await expect(see(page)).toBeVisible()
    await expect(row(page, mine.signature)).toHaveCount(0)
    await page.mouse.move(1, 1)
    const button = row(page, older[1].signature).first().getByRole("button")
    if (focused) await button.focus()
    const track = page.locator("#m-recent")
    const before = await track.evaluateHandle((track) => {
      const [animation] = track.getAnimations()
      animation.currentTime = 2000
      return { animation, first: track.firstElementChild }
    })
    rows = [pull("newer-public", chain.slot() + 1, 95), ...rows]
    const updated = page.waitForResponse("**/api/v3/events?**")
    await page.clock.fastForward(10_500)
    expect(await (await updated).finished()).toBeNull()
    await page.clock.runFor(300)
    const after = await track.evaluate((track, before) => {
      const [animation] = track.getAnimations()
      return {
        sameAnimation: animation === before.animation,
        sameFirst: track.firstElementChild === before.first,
        paused: animation.playState === "paused",
        time: Number(animation.currentTime),
      }
    }, before)
    expect(after).toMatchObject({ sameAnimation: true, sameFirst: true, paused: focused })
    if (focused) {
      expect(after.time).toBe(2000)
      await expect(button).toBeFocused()
    } else {
      // Playwright's clock drives the refresh timer, but the animation has its own timeline.
      await expect
        .poll(() => before.evaluate(({ animation }) => Number(animation.currentTime)))
        .toBeGreaterThan(2000)
    }
    await expect(row(page, mine.signature)).toHaveCount(0)
    await expect(see(page)).toBeVisible()
    expect([signed.length, chain.calls.sent]).toEqual([0, 0])
  })
}

test("wallet restoration drops the old wallet's row before resolving an unopened coin", async ({
  page,
}) => {
  test.skip(!process.env.DRAW_ACCOUNT_E2E, "Requires the isolated draw-account fixture")
  await page.emulateMedia({ reducedMotion: "reduce" })
  const { chain, control, signed } = await serve(page, undefined, { injectSigner: false })
  const open = await chain.startLegacy(price)
  const address = chain.wallet.publicKey.toBase58()
  const won = await chain.settle()
  const earlier = pull("before-switch-request", chain.slot() - 10, 99)
  await index(page, () => [
    pull(won.signature, chain.slot(), won.position),
    admitted(open.signature, chain.slot() - 5),
    earlier,
  ])
  await savePurchases(page, address, [], [], open)
  await page.addInitScript(() => {
    localStorage.setItem(
      "privy:draw-account-fixture",
      JSON.stringify({ id: "B", address: "BkX7XsGjo89w4eD96Vc3d3RCJDKB3NLxkWdYA5soHea4" }),
    )
  })
  await page.clock.install()
  await page.goto("/?lang=en")
  await expect(row(page, won.signature)).toHaveCount(1)
  control.silent.add("getMultipleAccounts")
  await page.evaluate((address) => {
    localStorage.setItem("privy:draw-account-fixture", JSON.stringify({ id: "A", address }))
    window.dispatchEvent(new Event("draw-account-test-changed"))
  }, address)
  await expect(pack(page)).toBeVisible()
  await expect(row(page, won.signature)).toHaveCount(0)
  await waitOnPage(page)
  await expect(row(page, earlier.signature)).toHaveCount(1)
  await expect(row(page, won.signature)).toHaveCount(0)
  console.info("mock operations", { signatures: signed.length, purchases: chain.calls.sent })
  expect([signed.length, chain.calls.sent]).toEqual([0, 0])
})

test("wallet restoration holds eight recent pulls while the request is outside the index", async ({
  page,
}) => {
  test.skip(!process.env.DRAW_ACCOUNT_E2E, "Requires the isolated draw-account fixture")
  await page.emulateMedia({ reducedMotion: "reduce" })
  const { chain, control, signed } = await serve(page, undefined, { injectSigner: false })
  const open = await chain.startLegacy(price)
  const address = chain.wallet.publicKey.toBase58()
  const won = await chain.settle()
  control.silent.add("getMultipleAccounts")
  const other = Array.from({ length: 8 }, (_, i) => pull(`other-${i}`, chain.slot() - i - 3, i + 1))
  let first = other
  const pages: number[] = []
  await index(page, () => other)
  await page.route("**/api/v3/events?**", (route) => {
    const pageNumber = Number(new URL(route.request().url()).searchParams.get("page"))
    pages.push(pageNumber)
    return route.fulfill({ json: { items: pageNumber === 1 ? first : [], pages: 5 } })
  })
  await savePurchases(page, address, [], [], open)
  await page.addInitScript((address) => {
    localStorage.setItem("privy:draw-account-fixture", JSON.stringify({ id: "A", address }))
  }, address)
  await page.clock.install()
  await page.goto("/?lang=en")
  await waitOnPage(page)
  await expect(page.locator("#m-recent .pull-note")).toHaveText("Recent pulls unavailable.")
  await expect(page.locator("#m-recent li[data-signature]")).toHaveCount(0)
  control.silent.clear()
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
  await page.clock.fastForward(46_000)
  await page.clock.runFor(500)
  await page.clock.fastForward(10_000)
  await expect(see(page)).toBeVisible()
  for (const draw of other) await expect(row(page, draw.signature)).toHaveCount(1)
  pages.length = 0
  first = [pull(won.signature, chain.slot(), won.position), ...other]
  await page.clock.fastForward(10_500)
  await expect.poll(() => pages.slice()).toContain(1)
  await page.clock.runFor(500)
  expect(pages).not.toContain(2)
  await expect(row(page, won.signature)).toHaveCount(0)
  console.info("mock operations", { signatures: signed.length, purchases: chain.calls.sent })
  expect([signed.length, chain.calls.sent]).toEqual([0, 0])
})

const publicPulls = Array.from({ length: 8 }, (_, i) => pull(`public-${i}`, 100 - i, i + 1))
const accountTrigger = (page: Page) => page.locator(".account-trigger")

async function recentAccount(page: Page, address: string, delayed = false) {
  await page.addInitScript(
    ({ address, delayed }) => {
      localStorage.setItem("privy:draw-account-fixture", JSON.stringify({ id: "reader", address }))
      if (delayed) sessionStorage.setItem("draw-account-delay-session", "1")
    },
    { address, delayed },
  )
}

async function tabToPull(page: Page, index: number) {
  await page.mouse.move(1, 1)
  await row(page, publicPulls[index - 1].signature)
    .first()
    .locator("button")
    .focus()
  await page.keyboard.press("Tab")
  const selected = row(page, publicPulls[index].signature).first().locator("button")
  await expect(selected).toBeFocused()
  await expect(selected).toBeInViewport()
  return selected
}

async function refreshPulls(page: Page) {
  const response = page.waitForResponse("**/api/v3/events?**")
  await page.clock.fastForward(10_600)
  await (await response).finished()
}

async function seekTickerTo(target: Locator) {
  await target.evaluate((target) => {
    const card = target.closest("li")!
    const [animation] = card.parentElement!.getAnimations()
    const pixelsPerSecond = 40
    animation.currentTime = (parseFloat(card.style.translate) / pixelsPerSecond) * 1000
  })
}

async function restoreRecentAccount(page: Page) {
  await page.evaluate(() => window.dispatchEvent(new Event("draw-account-test-changed")))
  await expect(accountTrigger(page)).toBeVisible()
}

async function chooseRecentAccount(
  page: Page,
  account: { id: string; address: string | null } | null,
) {
  await page.evaluate((account) => {
    if (account) localStorage.setItem("privy:draw-account-fixture", JSON.stringify(account))
    else localStorage.removeItem("privy:draw-account-fixture")
    window.dispatchEvent(new Event("draw-account-test-changed"))
  }, account)
  await expect(page.locator('#menu-account [aria-describedby="account-balance"]')).toHaveCount(
    account?.address ? 1 : 0,
  )
}

async function notifyRecentSession(page: Page) {
  await page.evaluate(() => {
    for (let i = 0; i < 3; i++) {
      window.dispatchEvent(new Event("draw-account-test-changed"))
      window.dispatchEvent(new StorageEvent("storage"))
    }
  })
  await page.clock.runFor(50)
}

async function opensFocusedPull(page: Page, selected: ReturnType<Page["locator"]>, name: string) {
  await expect.soft(selected).toBeFocused({ timeout: 400 })
  await expect.soft(selected).toBeInViewport({ timeout: 400 })
  await page.keyboard.press("Enter")
  await expect(page.locator("dialog[open]")).toHaveCount(1, { timeout: 1500 })
  await expect(page.getByRole("dialog", { name, exact: true })).toBeVisible()
}

const stillUpdates = [
  { label: "one pull, first", count: 1, position: 0 },
  { label: "two pulls, first", count: 2, position: 0 },
  { label: "two pulls, last", count: 2, position: 1 },
  { label: "eight pulls, first", count: 8, position: 0 },
  { label: "eight pulls, middle after scrolling", count: 8, position: 3, scroll: true },
  { label: "eight pulls, last becomes ninth", count: 8, position: 7 },
  { label: "eight pulls, hide the buyer's pull on the left", count: 8, position: 1, hide: true },
] as const

async function watchPull(selected: Locator) {
  const button = (await selected.elementHandle())!
  const removal = await button.evaluateHandle((button) => {
    const state = { removed: false }
    new MutationObserver((records) => {
      state.removed ||= records.some((record) =>
        Array.from(record.removedNodes).some((node) => node.contains(button)),
      )
    }).observe(button.closest("#m-recent")!, { childList: true, subtree: true })
    return state
  })
  const position = () =>
    button.evaluate((button) => {
      const view = button.closest<HTMLElement>(".ticker")!
      const { x, y, right } = button.getBoundingClientRect()
      const edge = view.getBoundingClientRect()
      const style = getComputedStyle(button)
      const ring = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset)
      return {
        x,
        y,
        ringX: x - ring,
        ringY: y - ring,
        fullyVisible: x - ring >= edge.left - 1 && right + ring <= edge.right + 1,
        keyboardFocus: button.matches(":focus-visible"),
        scroll: view.scrollLeft,
        limit: view.scrollWidth - view.clientWidth,
      }
    })
  return { button, removal, position }
}

type PullWatch = Awaited<ReturnType<typeof watchPull>>
type PullPosition = Awaited<ReturnType<PullWatch["position"]>>

function expectSamePosition(before: PullPosition, after: PullPosition, ring = true) {
  const axes = ring ? (["x", "y", "ringX", "ringY"] as const) : (["x", "y"] as const)
  for (const axis of axes)
    expect.soft(Math.abs(after[axis] - before[axis]), axis).toBeLessThanOrEqual(1)
}

async function expectPullRestored(
  page: Page,
  selected: Locator,
  watch: PullWatch,
  before: PullPosition,
  label: string,
  ring = true,
) {
  await expect(page.locator("dialog[open]")).toHaveCount(0)
  expect(await watch.removal.jsonValue(), "the original card never left the list").toEqual({
    removed: false,
  })
  await expect(selected).toBeFocused({ timeout: 1200 })
  expect(await watch.button.evaluate((button) => button === document.activeElement)).toBe(true)
  const after = await watch.position()
  console.info("still pull restored", JSON.stringify({ label, before, after }))
  expectSamePosition(before, after, ring)
}

for (const width of [1440, 390]) {
  for (const scenario of stillUpdates) {
    test(`wallet restoration: still pull holds its position at ${width}px (${scenario.label})`, async ({
      page,
    }) => {
      test.skip(!process.env.DRAW_ACCOUNT_E2E, "Requires the isolated draw-account fixture")
      const { chain, control, signed } = await serve(page, undefined, { injectSigner: false })
      const address = chain.wallet.publicKey.toBase58()
      const open = "hide" in scenario ? await chain.startLegacy(price) : undefined
      let rows = publicPulls.slice(0, scenario.count)
      const buyerPull = rows[0]
      const fresh = pull("new-public", 101, 25)
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
      await page.emulateMedia({ reducedMotion: "reduce" })
      await index(page, () => rows)
      await recentAccount(page, address)
      await page.clock.install()
      await page.goto("/?lang=en")
      await expect(accountTrigger(page)).toBeVisible()
      await page.evaluate(() => document.fonts.ready)

      const selected =
        scenario.position > 0
          ? await tabToPull(page, scenario.position)
          : row(page, buyerPull.signature).locator("button")
      if (!scenario.position) {
        await selected.focus()
        await page.keyboard.press("Shift+Tab")
        await page.keyboard.press("Tab")
      }
      await expect(selected).toBeFocused()
      if ("scroll" in scenario) {
        const distance = await selected.evaluate((button) => {
          const view = button.closest<HTMLElement>(".ticker")!
          const before = view.scrollLeft
          const { left, right } = button.getBoundingClientRect()
          const edge = view.getBoundingClientRect()
          const room = parseFloat(getComputedStyle(view).paddingLeft)
          view.scrollLeft += left - edge.left - room > edge.right - room - right ? 32 : -32
          return Math.abs(view.scrollLeft - before)
        })
        expect(distance).toBeGreaterThan(0)
      }

      const watch = await watchPull(selected)
      const before = await watch.position()
      expect(before.fullyVisible && before.keyboardFocus).toBe(true)
      if (open) {
        control.silent.add("getMultipleAccounts")
        rows = [...rows, admitted(open.signature, buyerPull.slot)]
        await refreshPulls(page)
        await page.evaluate(
          ({ key, value }) => {
            localStorage.setItem(key, value)
            window.dispatchEvent(new StorageEvent("storage", { key, newValue: value }))
          },
          {
            key: purchaseKey(address),
            value: JSON.stringify({ open, results: [], refunds: [] }),
          },
        )
        await expect(row(page, buyerPull.signature)).toHaveCount(0)
      } else {
        rows = [fresh, ...rows]
        await refreshPulls(page)
        await expect(row(page, fresh.signature)).toHaveCount(1)
      }

      const after = await watch.position()
      console.info(
        "still pull position",
        JSON.stringify({ width, scenario: scenario.label, before, after }),
      )
      expectSamePosition(before, after)
      expect(await watch.removal.jsonValue()).toEqual({ removed: false })
      expect(after.fullyVisible && after.keyboardFocus).toBe(true)
      const name = await selected.locator("b").innerText()
      await opensFocusedPull(page, selected, name)
      await page.keyboard.press("Escape")
      const label = `${width}px ${scenario.label}`
      await expectPullRestored(page, selected, watch, after, label)
      await opensFocusedPull(page, selected, name)
      await page.keyboard.press("Escape")
      await expectPullRestored(page, selected, watch, after, label)
      await accountTrigger(page).focus()

      const shown = page.locator("#m-recent > li[data-signature]")
      const expected = (open ? rows.slice(1, -1) : rows.slice(0, 8)).map((draw) => draw.signature)
      await expect(shown).toHaveCount(expected.length)
      expect(
        await shown.evaluateAll((cards) =>
          cards.map((card) => card.getAttribute("data-signature")),
        ),
      ).toEqual(expected)
      const order = await shown.first().evaluate((first) => {
        const view = first.closest<HTMLElement>(".ticker")!
        view.scrollLeft = 0
        const padding = parseFloat(getComputedStyle(view).paddingLeft)
        const cards = Array.from(first.parentElement!.children)
        return {
          leftGap: first.getBoundingClientRect().left - view.getBoundingClientRect().left - padding,
          tabOrder: cards.map((card) => card.querySelector("button")?.tabIndex),
          leftToRight: cards.every(
            (card, i) =>
              !i || cards[i - 1].getBoundingClientRect().right <= card.getBoundingClientRect().left,
          ),
        }
      })
      expect.soft(Math.abs(order.leftGap)).toBeLessThanOrEqual(1)
      expect(order.tabOrder).toEqual(expected.map(() => 0))
      expect(order.leftToRight).toBe(true)
      expect([signed.length, chain.calls.sent]).toEqual([0, 0])
    })
  }

  // New results can arrive while the reader is inside a detail. Each way out leads back to the same card.
  test(`wallet restoration: still pull returns from detail at ${width}px`, async ({ page }) => {
    test.skip(!process.env.DRAW_ACCOUNT_E2E, "Requires the isolated draw-account fixture")
    const { chain } = await serve(page, undefined, { injectSigner: false })
    let rows = publicPulls
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    await page.emulateMedia({ reducedMotion: "reduce" })
    await index(page, () => rows)
    await recentAccount(page, chain.wallet.publicKey.toBase58())
    await page.clock.install()
    await page.goto("/?lang=en")
    await expect(accountTrigger(page)).toBeVisible()
    await page.evaluate(() => document.fonts.ready)

    const selected = await tabToPull(page, 7)
    const name = await selected.locator("b").innerText()
    const watch = await watchPull(selected)
    const before = await watch.position()
    const dialog = page.getByRole("dialog", { name, exact: true })
    const closes = [
      { label: "Escape", close: () => page.keyboard.press("Escape"), ring: true },
      { label: "Close button", close: () => dialog.getByRole("button", { name: "Close" }).click() },
      { label: "backdrop", close: () => page.mouse.click(5, 5) },
      {
        label: "browser close request",
        close: () => dialog.evaluate((element: HTMLDialogElement) => element.requestClose()),
      },
    ]
    for (const [i, { label, close, ring }] of closes.entries()) {
      await opensFocusedPull(page, selected, name)
      const fresh = pull(`while-open-${i}`, 110 + i, 25 + i)
      rows = [fresh, ...rows]
      await refreshPulls(page)
      await expect(row(page, fresh.signature)).toHaveCount(1)
      expect(await watch.removal.jsonValue()).toEqual({ removed: false })
      expectSamePosition(before, await watch.position(), false)
      await close()
      await expectPullRestored(page, selected, watch, before, `${width}px ${label}`, ring ?? false)
    }

    // Leaving the page with the detail still open discards the old layout and the extra ninth card.
    await opensFocusedPull(page, selected, name)
    await page.goto("/market?lang=en")
    await page.goBack()
    await expect(page.locator("dialog[open]")).toHaveCount(0)
    const shown = page.locator("#m-recent > li[data-signature]")
    await expect(shown).toHaveCount(8)
    expect(
      await shown.evaluateAll((cards) => cards.map((card) => card.getAttribute("data-signature"))),
    ).toEqual(rows.slice(0, 8).map((draw) => draw.signature))
    expect(
      await page
        .locator("#m-recent")
        .evaluate((track) => [track.style.paddingLeft, track.style.paddingRight]),
    ).toEqual(["", ""])
  })
}

// After the last kept pull loses focus, the reader sees why the history is empty without another refresh.
test("wallet restoration: still pull shows the latest empty notice on focus leave", async ({
  page,
}) => {
  test.skip(!process.env.DRAW_ACCOUNT_E2E, "Requires the isolated draw-account fixture")
  const { chain } = await serve(page, undefined, { injectSigner: false })
  let rows = publicPulls.slice(0, 2)
  await page.emulateMedia({ reducedMotion: "reduce" })
  await index(page, () => rows)
  await recentAccount(page, chain.wallet.publicKey.toBase58())
  await page.clock.install()
  await page.goto("/?lang=en")
  await expect(accountTrigger(page)).toBeVisible()
  const selected = await tabToPull(page, 1)
  rows = []
  await refreshPulls(page)
  await expect(row(page, publicPulls[0].signature)).toHaveCount(0)
  await expect(selected).toBeFocused()
  await page.keyboard.press("Tab")
  await expect(selected).toHaveCount(0)
  const note = page.locator("#m-recent .pull-note")
  await expect(note).toHaveCount(1, { timeout: 1000 })
  await expect(note).toHaveText("No pulls yet. Be the first.")
})

// A detail opener must stop appearing in the history as soon as it could reveal the buyer's unseen result.
test("wallet restoration: still pull hides a withheld detail opener", async ({ page }) => {
  test.skip(!process.env.DRAW_ACCOUNT_E2E, "Requires the isolated draw-account fixture")
  const { chain, control } = await serve(page, undefined, { injectSigner: false })
  const address = chain.wallet.publicKey.toBase58()
  const open = await chain.startLegacy(price)
  const earlier = publicPulls[1]
  const withheld = publicPulls[2]
  await page.emulateMedia({ reducedMotion: "reduce" })
  await index(page, () => [earlier, withheld, admitted(open.signature, withheld.slot)])
  await recentAccount(page, address)
  await page.clock.install()
  await page.goto("/?lang=en")
  await expect(accountTrigger(page)).toBeVisible()
  const selected = await tabToPull(page, 2)
  const name = await selected.locator("b").innerText()
  await opensFocusedPull(page, selected, name)

  control.silent.add("getMultipleAccounts")
  await page.evaluate(
    ({ key, value }) => {
      localStorage.setItem(key, value)
      window.dispatchEvent(new StorageEvent("storage", { key, newValue: value }))
    },
    {
      key: purchaseKey(address),
      value: JSON.stringify({ open, results: [], refunds: [] }),
    },
  )
  await expect(selected).toHaveCount(0)
  await expect(page.getByRole("dialog", { name, exact: true })).toBeVisible()
  await expect(page.locator("#m-recent .pull-note")).toHaveText("Recent pulls unavailable.")
  await page.keyboard.press("Escape")
  await expect(page.locator("dialog[open]")).toHaveCount(0)
  await expect(selected).toHaveCount(0)
})

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  // After a delayed return to the wallet, Enter should still open the card the reader selected.
  test(`wallet restoration keeps the selected public pull (${reducedMotion})`, async ({ page }) => {
    test.skip(!process.env.DRAW_ACCOUNT_E2E, "Requires the isolated draw-account fixture")
    const { chain, signed } = await serve(page, undefined, { injectSigner: false })
    await page.emulateMedia({ reducedMotion })
    await index(page, () => publicPulls)
    await recentAccount(page, chain.wallet.publicKey.toBase58(), true)
    await page.goto("/?lang=en")
    await expect(page.locator("html")).toHaveAttribute("data-draw-account-started", "true")
    const selected = await tabToPull(page, 1)
    const name = await selected.locator("b").innerText()
    await restoreRecentAccount(page)
    await opensFocusedPull(page, selected, name)
    expect([signed.length, chain.calls.sent]).toEqual([0, 0])
  })

  // A ninth pull arriving during restoration should not send a keyboard reader back to the start.
  test(`wallet restoration keeps the selected ninth pull (${reducedMotion})`, async ({ page }) => {
    test.skip(!process.env.DRAW_ACCOUNT_E2E, "Requires the isolated draw-account fixture")
    const { chain, signed } = await serve(page, undefined, { injectSigner: false })
    await page.emulateMedia({ reducedMotion })
    let rows = publicPulls
    await index(page, () => rows)
    await recentAccount(page, chain.wallet.publicKey.toBase58(), true)
    await page.clock.install()
    await page.goto("/?lang=en")
    await expect(page.locator("html")).toHaveAttribute("data-draw-account-started", "true")
    const selected = await tabToPull(page, 7)
    const name = await selected.locator("b").innerText()
    const arrival = pull("new-public", 101, 25)
    const fresh = row(page, arrival.signature)
    const track = page.locator("#m-recent")
    const playState = () => track.evaluate((track) => track.getAnimations()[0]?.playState)
    rows = [arrival, ...rows]
    await refreshPulls(page)

    if (reducedMotion === "reduce") {
      await expect(fresh).toHaveCount(1)
      await expect(track.locator("li[data-signature]").nth(8).locator("button")).toBeFocused()
    } else {
      await expect.poll(playState).toBe("paused")
      // Recycle the cards ahead of the selection so the next arrival is queued while focus still holds.
      await seekTickerTo(selected)
      await page.clock.runFor(1000)
      await expect(fresh.first()).toBeAttached()
      await expect(fresh.first()).not.toBeInViewport()
    }

    await expect(selected).toBeFocused()
    await restoreRecentAccount(page)
    if (reducedMotion === "no-preference") await expect.poll(playState).toBe("paused")
    await opensFocusedPull(page, selected, name)

    if (reducedMotion === "no-preference") {
      await page.keyboard.press("Escape")
      await expect(page.locator("dialog[open]")).toHaveCount(0)
      await action(page).getByRole("button", { name: "Draw now" }).focus()
      await expect.poll(playState).toBe("running")
      // Bring the queued arrival into view without waiting for the whole ticker to pass.
      await seekTickerTo(fresh.first())
      await expect(fresh.first()).toBeInViewport()
    }
    expect([signed.length, chain.calls.sent]).toEqual([0, 0])
  })
}

// A card removed for privacy should not keep later public pulls paused.
test("wallet restoration restarts the ticker after a focused pull is hidden", async ({ page }) => {
  test.skip(!process.env.DRAW_ACCOUNT_E2E, "Requires the isolated draw-account fixture")
  const { chain, control, signed } = await serve(page, undefined, { injectSigner: false })
  const address = chain.wallet.publicKey.toBase58()
  const open = await chain.startLegacy(price)
  control.silent.add("getMultipleAccounts")
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await index(page, () => publicPulls)
  await recentAccount(page, address)
  await page.goto("/?lang=en")
  await expect(accountTrigger(page)).toBeVisible()

  const track = page.locator("#m-recent")
  const playState = () => track.evaluate((track) => track.getAnimations()[0]?.playState)
  const note = track.locator(".pull-note")
  const changeAccount = (loading: boolean) =>
    page.evaluate(
      ({ address, loading }) => {
        if (loading) sessionStorage.setItem("draw-account-loading", "1")
        else sessionStorage.removeItem("draw-account-loading")
        localStorage.setItem(
          "privy:draw-account-fixture",
          JSON.stringify({
            id: loading ? "next-reader" : "reader",
            address: loading ? null : address,
          }),
        )
        window.dispatchEvent(new Event("draw-account-test-changed"))
      },
      { address, loading },
    )
  const setUnopened = (unopened: boolean) =>
    page.evaluate(
      ({ key, value }) => {
        if (value) localStorage.setItem(key, value)
        else localStorage.removeItem(key)
        window.dispatchEvent(new StorageEvent("storage", { key, newValue: value }))
      },
      {
        key: purchaseKey(address),
        value: unopened ? JSON.stringify({ open, results: [], refunds: [] }) : null,
      },
    )

  await test.step("hide all cards while deciding which wallet owns the purchase", async () => {
    await tabToPull(page, 1)
    await expect.poll(playState).toBe("paused")
    await changeAccount(true)
    await setUnopened(true)
    await expect(track.locator("li")).toHaveCount(0)
    await setUnopened(false)
    await changeAccount(false)
    await expect(row(page, publicPulls[1].signature).first()).toBeInViewport()
    await expect.poll(playState).toBe("running")
  })

  await test.step("show a notice when no card can be classified as public", async () => {
    await tabToPull(page, 1)
    await expect.poll(playState).toBe("paused")
    await setUnopened(true)
    await expect(note).toHaveText("Recent pulls unavailable.")
    await expect(track.locator("li[data-signature]")).toHaveCount(0)
    await setUnopened(false)
    await expect(row(page, publicPulls[1].signature).first()).toBeInViewport()
    await expect.poll(playState).toBe("running")
  })
  expect([signed.length, chain.calls.sent]).toEqual([0, 0])
})

// When a result becomes public in another tab, Enter should still open the other person's selected card.
test("wallet restoration keeps a public selection when another tab sees its result", async ({
  page,
  context,
}) => {
  test.skip(!process.env.DRAW_ACCOUNT_E2E, "Requires the isolated draw-account fixture")
  const { chain, signed } = await serve(page, undefined, { injectSigner: false })
  const open = await chain.startLegacy(price)
  const address = chain.wallet.publicKey.toBase58()
  const won = await chain.settle()
  const result = savedPurchase(address, {
    ...open,
    serial: won.position,
    signature: won.signature,
    purchaseSignature: open.signature,
  })
  const myPull = pull(won.signature, chain.slot(), won.position)
  await page.emulateMedia({ reducedMotion: "reduce" })
  await recentAccount(page, address)
  await index(page, () => [myPull, admitted(open.signature, chain.slot() - 1), ...publicPulls])
  const buyerFlowReady = page.waitForRequest(
    (request) =>
      new URL(request.url()).pathname === "/api/gacha/status" &&
      request.headers()["x-draw-buyer"] === address,
  )
  await page.goto("/?lang=en")
  await expect(accountTrigger(page)).toBeVisible()
  const other = await context.newPage()
  await other.route("**/other-tab", (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>Other tab</title>" }),
  )
  await other.goto("/other-tab")
  await page.bringToFront()
  const key = purchaseKey(address)
  const save = (opened: boolean) =>
    other.evaluate(
      ([key, record]) => localStorage.setItem(key, record),
      [key, JSON.stringify({ results: [result], refunds: [], open: opened ? undefined : open })],
    )
  // The wallet header can appear before the buyer flow reads its saved purchase.
  await buyerFlowReady
  await save(false)
  await expect(row(page, myPull.signature)).toHaveCount(0)
  const selected = await tabToPull(page, 1)
  const name = await selected.locator("b").innerText()
  await save(true)
  await expect(row(page, myPull.signature)).toHaveCount(1)
  await opensFocusedPull(page, selected, name)
  expect([signed.length, chain.calls.sent]).toEqual([0, 0])
})

// A public refresh should not force readers using reduced motion to find their card a second time.
test("new public pulls preserve the ticker selection in reduced motion", async ({ page }) => {
  const { chain, signed } = await serve(page, undefined, { injectSigner: false })
  await page.emulateMedia({ reducedMotion: "reduce" })
  let rows = publicPulls
  await index(page, () => rows)
  await page.clock.install()
  await page.goto("/?lang=en")
  const selected = await tabToPull(page, 1)
  const name = await selected.locator("b").innerText()
  rows = [pull("new-public", 101, 25), ...rows]
  await refreshPulls(page)
  await expect(row(page, "new-public")).toHaveCount(1)
  await opensFocusedPull(page, selected, name)
  expect([signed.length, chain.calls.sent]).toEqual([0, 0])
})

// A history page shifting between reads should neither duplicate buttons nor expose an unopened coin on account change.
test("wallet restoration handles duplicate settlements across history pages", async ({ page }) => {
  test.skip(!process.env.DRAW_ACCOUNT_E2E, "Requires the isolated draw-account fixture")
  const { chain, control, signed } = await serve(page, undefined, { injectSigner: false })
  const open = await chain.startLegacy(price)
  const buyer = chain.wallet.publicKey.toBase58()
  const won = await chain.settle()
  const mine = pull(won.signature, chain.slot(), won.position)
  const prior = pull("before-my-request", mine.slot - 3, 99)
  const request = admitted(open.signature, mine.slot - 2)
  const newerTransfers = Array.from({ length: 49 }, (_, i) => ({
    ...admitted(`transfer-${i}`, mine.slot + 49 - i),
    kind: "transfer",
  }))
  await page.emulateMedia({ reducedMotion: "reduce" })
  await index(page, () => [])
  await page.route("**/api/v3/events?**", (route) => {
    const pageNumber = new URL(route.request().url()).searchParams.get("page")
    return route.fulfill({
      json: {
        pages: 2,
        items: pageNumber === "1" ? [...newerTransfers, mine] : [mine, request, prior],
      },
    })
  })
  await recentAccount(page, "BkX7XsGjo89w4eD96Vc3d3RCJDKB3NLxkWdYA5soHea4")
  await savePurchases(page, buyer, [], [], open)
  await page.goto("/?lang=en")
  await expect(row(page, prior.signature)).toHaveCount(1)
  expect.soft(await row(page, mine.signature).count()).toBe(1)
  control.silent.add("getMultipleAccounts")
  const ownCards = await page.evaluate(
    ({ buyer, signature }) => {
      localStorage.setItem(
        "privy:draw-account-fixture",
        JSON.stringify({ id: "buyer", address: buyer }),
      )
      window.dispatchEvent(new Event("draw-account-test-changed"))
      return [...document.querySelectorAll<HTMLElement>("#m-recent li")].filter(
        (card) => card.dataset.signature === signature,
      ).length
    },
    { buyer, signature: mine.signature },
  )
  expect(ownCards).toBe(0)
  await expect(row(page, prior.signature)).toHaveCount(1)
  await expect(row(page, mine.signature)).toHaveCount(0)
  expect([signed.length, chain.calls.sent]).toEqual([0, 0])
})

// Several cards may become private at once. Readers should still see the eligible cards without waiting or moving the pointer.
test("wallet restoration keeps eligible pulls in view after repeated removals and resizing", async ({
  page,
}) => {
  test.skip(!process.env.DRAW_ACCOUNT_E2E, "Requires the isolated draw-account fixture")
  const { chain, control, signed } = await serve(page, undefined, { injectSigner: false })
  const buyer = chain.wallet.publicKey.toBase58()
  const open = await chain.startLegacy(price)
  const requestSigns = ["2", "3", "4", "5"].map((head) => head + open.signature.slice(1))
  const requests = [1, 4, 6].map((index, i) => admitted(requestSigns[i], publicPulls[index].slot))
  await recentAccount(page, buyer)
  await index(page, () => [...publicPulls, ...requests])
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await page.goto("/?lang=en")
  await expect(accountTrigger(page)).toBeVisible()
  const view = page.locator(".ticker")
  await view.scrollIntoViewIfNeeded()
  await view.hover({ position: { x: 20, y: 20 } })
  const track = page.locator("#m-recent")
  await track.evaluate((element) => (element.getAnimations()[0].currentTime = 0))
  const visiblePulls = () =>
    view.evaluate((view) => {
      const edge = view.getBoundingClientRect()
      return [...view.querySelectorAll("li[data-signature]")].flatMap((card) => {
        const box = card.getBoundingClientRect()
        return box.left < edge.right && box.right > edge.left
          ? [card.getAttribute("data-signature")]
          : []
      })
    })
  const pauseAt = (request: string) =>
    page.evaluate(
      ({ key, value }) => {
        localStorage.setItem(key, value)
        window.dispatchEvent(new StorageEvent("storage", { key, newValue: value }))
        return [...document.querySelectorAll<HTMLElement>("#m-recent li[data-signature]")].map(
          (card) => card.dataset.signature,
        )
      },
      {
        key: purchaseKey(buyer),
        value: JSON.stringify({ open: { ...open, signature: request }, results: [], refunds: [] }),
      },
    )

  control.silent.add("getMultipleAccounts")
  const anchor = row(page, publicPulls[2].signature).first()
  const before = await anchor.boundingBox()
  expect(await visiblePulls()).toContain(publicPulls[2].signature)
  expect(await pauseAt(requests[0].signature)).not.toContain(publicPulls[1].signature)
  expect(await visiblePulls()).toContain(publicPulls[2].signature)
  expect((await anchor.boundingBox())!.x).toBeCloseTo(before!.x, 0)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect.poll(visiblePulls, { timeout: 1500 }).toContain(publicPulls[2].signature)
  expect(await pauseAt(requests[1].signature)).not.toContain(publicPulls[4].signature)
  await expect.poll(visiblePulls, { timeout: 1500 }).toContain(publicPulls[5].signature)
  expect(await pauseAt(requests[2].signature)).not.toContain(publicPulls[6].signature)
  await expect.poll(visiblePulls, { timeout: 1500 }).toContain(publicPulls[7].signature)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await expect.poll(visiblePulls, { timeout: 1500 }).toContain(publicPulls[7].signature)
  expect(await pauseAt(requestSigns[3])).toEqual([])
  expect([signed.length, chain.calls.sent]).toEqual([0, 0])
})

for (const width of [1440, 390]) {
  test(`new public pulls preserve the ticker detail opener across motion changes at ${width}px`, async ({
    page,
  }) => {
    const { chain, control } = await serve(page, undefined, { injectSigner: false })
    const signatureRequests = await monitorRecentSignatures(page)
    let rows = publicPulls
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    await page.emulateMedia({ reducedMotion: "reduce" })
    await index(page, () => rows)
    await installPausedClock(page)
    const firstPool = page.waitForResponse("**/api/v3/inventory?**")
    await page.goto("/?lang=en")
    expect(await (await firstPool).finished()).toBeNull()
    const selected = await tabToPull(page, 7)
    const name = await selected.locator("b").innerText()
    const watch = await watchPull(selected)
    await opensFocusedPull(page, selected, name)

    const view = page.locator(".ticker")
    await page.emulateMedia({ reducedMotion: "no-preference" })
    await expect(view).toHaveAttribute("data-mode", "run")
    await page.emulateMedia({ reducedMotion: "reduce" })
    await expect(view).toHaveAttribute("data-mode", "still")
    rows = [pull("while-motion-changed", 110, 25), ...rows]
    await refreshPulls(page)
    await expect(row(page, "while-motion-changed")).toHaveCount(1)
    await page.keyboard.press("Escape")
    await expect(page.locator("dialog[open]")).toHaveCount(0)
    expect.soft(await watch.removal.jsonValue()).toEqual({ removed: false })
    await opensFocusedPull(page, selected, name)
    expect(await watch.button.evaluate((button) => button.isConnected)).toBe(true)

    await page.emulateMedia({ reducedMotion: "no-preference" })
    await expect(view).toHaveAttribute("data-mode", "run")
    await watch.button.evaluate((button) => {
      const card = button.closest("li")!
      const track = card.parentElement!
      const [animation] = track.getAnimations()
      const gap = parseFloat(getComputedStyle(track).columnGap)
      const right = parseFloat(card.style.translate) + card.getBoundingClientRect().width + gap
      const pixelsPerSecond = 40
      animation.currentTime = ((right + 1) / pixelsPerSecond) * 1000
    })
    await page.clock.runFor(1000)
    expect(await watch.button.evaluate((button) => button.isConnected)).toBe(false)
    await expect(page.getByRole("dialog", { name, exact: true })).toBeVisible()

    await page.emulateMedia({ reducedMotion: "reduce" })
    await expect(view).toHaveAttribute("data-mode", "still")
    await page.keyboard.press("Escape")
    await expect(page.locator("dialog[open]")).toHaveCount(0)
    expect(await watch.button.evaluate((button) => button === document.activeElement)).toBe(true)
    await opensFocusedPull(page, selected, name)
    recordRecentOperations(control, await signatureRequests(), chain.calls.sent)
  })

  test(`new public pulls preserve the ticker scroll during outside focus at ${width}px`, async ({
    page,
  }) => {
    const { chain, control } = await serve(page, undefined, { injectSigner: false })
    const signatureRequests = await monitorRecentSignatures(page)
    const height = width === 390 ? 844 : 900
    await page.setViewportSize({ width, height })
    await page.emulateMedia({ reducedMotion: "reduce" })
    await index(page, () => publicPulls)
    const reads: number[] = []
    await page.route("**/api/v3/events?**", (route) => {
      reads.push(Number(new URL(route.request().url()).searchParams.get("page")))
      return reads.length === 1
        ? route.fulfill({ json: { items: publicPulls, pages: 1 } })
        : route.fulfill({ status: 503, json: {} })
    })
    await installPausedClock(page)
    const firstPool = poolResponse(page)
    await page.goto("/?lang=en")
    expect(await (await firstPool).finished()).toBeNull()
    const view = page.locator(".ticker")
    await expect(row(page, publicPulls[0].signature)).toHaveCount(1)
    const outside =
      width === 390
        ? page.locator("#main-navigation a").first()
        : page.locator(".header-controls button").first()
    await outside.focus()
    await expect(outside).toBeFocused()
    expect(await outside.evaluate((link) => link.matches(":focus-visible"))).toBe(true)
    await view.scrollIntoViewIfNeeded()
    const before = await view.evaluate((view) => ((view.scrollLeft = 120), view.scrollLeft))
    expect(before).toBe(120)
    await page.setViewportSize({ width: width === 390 ? 310 : 1200, height })
    await page.clock.runFor(50)
    const after = await view.evaluate((view) => view.scrollLeft)
    console.info("outside focus resize", { width, before, after })
    expect.soft(after).toBe(before)
    await expect(outside).toBeFocused()

    await page.setViewportSize({ width, height })
    const selected = await tabToPull(page, 7)
    const watch = await watchPull(selected)
    expect((await watch.position()).fullyVisible).toBe(true)
    await page.setViewportSize({ width: width === 390 ? 310 : 1200, height })
    await expect
      .poll(async () => {
        await page.clock.runFor(50)
        return (await watch.position()).fullyVisible
      })
      .toBe(true)
    await expect(selected).toBeFocused()
    await refreshPulls(page)
    await page.clock.runFor(50)
    await expect(recentCards(page)).toHaveCount(8)
    await expect(selected).toBeFocused()
    console.info("history page reads", { width, scenario: "failed refresh", pages: reads })
    expect(reads).toEqual([1, 1])
    recordRecentOperations(control, await signatureRequests(), chain.calls.sent)
  })
}

function recordRecentOperations(
  control: { asked: Record<string, number> },
  signatures: number,
  purchases: number,
  expected = 0,
) {
  const operations = {
    quotes: control.asked.quote ?? 0,
    signatures,
    sends: control.asked.sendTransaction ?? 0,
    purchases,
  }
  console.info("mock operations", operations)
  expect(operations).toEqual({
    quotes: expected,
    signatures: expected,
    sends: expected,
    purchases: expected,
  })
}

const recentCards = (page: Page) => page.locator("#m-recent > li[data-signature]")
const recentSignatures = (page: Page) =>
  recentCards(page).evaluateAll((cards) => cards.map((card) => card.getAttribute("data-signature")))
const poolResponse = (page: Page) => page.waitForResponse("**/api/v3/inventory?**")
const historyResponse = (page: Page, number: number) =>
  page.waitForResponse(`**/api/v3/events?page=${number}&**`)

const unopenedRecent = {
  requestId: "0".repeat(32),
  signature: "4".repeat(88),
  ticket: "6".repeat(44),
  paid: price,
  lastValidBlockHeight: 2000,
  confirmed: true as const,
}

async function expectNoPrivatePaint(page: Page, signature: string) {
  return page.evaluateHandle((signature) => {
    const state = { paints: 0 }
    const selector = `#m-recent [data-signature="${CSS.escape(signature)}"]`
    state.paints += document.querySelectorAll(selector).length
    const track = document.querySelector("#m-recent")!
    const privateCard = `[data-signature="${CSS.escape(signature)}"]`
    new MutationObserver((records) => {
      state.paints += records
        .flatMap(({ addedNodes }) => Array.from(addedNodes))
        .filter(
          (node) =>
            node instanceof Element &&
            (node.matches(privateCard) || node.querySelector(privateCard)),
        ).length
    }).observe(track, { childList: true, subtree: true })
    return state
  }, signature)
}

async function recentFrames(page: Page) {
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  )
}

async function monitorRecentSignatures(page: Page) {
  const key = "recentSignatureRequests"
  await page.addInitScript((key) => {
    Reflect.set(window, key, 0)
    window.addEventListener("draw-account-test-sign", () => {
      Reflect.set(window, key, Reflect.get(window, key) + 1)
    })
  }, key)
  return () => page.evaluate((key) => Number(Reflect.get(window, key)), key)
}

async function monitorRecentOperations(page: Page) {
  const control = { asked: { quote: 0, sendTransaction: 0 } }
  const signatureRequests = await monitorRecentSignatures(page)
  const purchases: string[] = []
  await page.route("**/api/gacha/status", (route) => route.fulfill({ json: { state: "open" } }))
  await page.route("**/api/gacha/quote", (route) => {
    control.asked.quote++
    return route.fulfill({ status: 503, json: {} })
  })
  await page.route(clusters.devnet.rpc + "**", (route) => {
    const { id, method } = route.request().postDataJSON()
    if (method === "getBalance")
      return route.fulfill({
        json: { jsonrpc: "2.0", id, result: { context: { slot: 1 }, value: 0 } },
      })
    if (method === "getMultipleAccounts") return
    if (method === "sendTransaction") {
      control.asked.sendTransaction++
      purchases.push(method)
      return route.fulfill({ status: 503, json: {} })
    }
    return route.fallback()
  })
  return async () => recordRecentOperations(control, await signatureRequests(), purchases.length)
}

for (const width of [1440, 390]) {
  for (const exit of ["switch", "sign out", "failed continuation"] as const) {
    test(`wallet restoration fills recent pulls after ${exit} at ${width}px`, async ({ page }) => {
      test.skip(!process.env.DRAW_ACCOUNT_E2E, "Requires the isolated draw-account fixture")
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
      await page.emulateMedia({ reducedMotion: "reduce" })
      const operations = await monitorRecentOperations(page)
      const mine = pull("5".repeat(88), 210, 20)
      const request = admitted(unopenedRecent.signature, 200)
      const stale = pull("discarded-session-draw", 190, 23)
      const initial = Promise.withResolvers<void>()
      const oldRead = Promise.withResolvers<void>()
      const pages: number[] = []
      const expected =
        exit === "switch" ? publicPulls : publicPulls.slice(0, exit === "sign out" ? 3 : 1)
      let pools = 0
      await recentAccount(page, fixtureWallet)
      await savePurchases(page, fixtureWallet, [], [], unopenedRecent)
      await index(
        page,
        () => [],
        () => ++pools < 3,
      )
      await page.route("**/api/v3/events?**", async (route) => {
        const number = Number(new URL(route.request().url()).searchParams.get("page"))
        pages.push(number)
        const reads = pages.length
        if (reads === 1) {
          await initial.promise
          return route.fulfill({ json: { items: [mine, request, ...publicPulls], pages: 1 } })
        }
        if (reads === 3) {
          await oldRead.promise
          return route.fulfill({ json: { items: [mine, stale, ...publicPulls], pages: 1 } })
        }
        if (number === 1)
          return route.fulfill({ json: { items: [request, publicPulls[0]], pages: 2 } })
        if (exit === "failed continuation") return route.fulfill({ status: 503, json: {} })
        // The boundary row can appear on both pages if the index changes between GETs.
        return route.fulfill({ json: { items: expected, pages: 2 } })
      })
      await installPausedClock(page)
      const firstPool = poolResponse(page)
      const firstHistory = historyResponse(page, 1)
      await page.goto("/?lang=en")
      await expect(page.locator('#menu-account [aria-describedby="account-balance"]')).toHaveCount(
        1,
      )
      const privatePaints = await expectNoPrivatePaint(page, mine.signature)
      const stalePaints = await expectNoPrivatePaint(page, stale.signature)
      initial.resolve()
      expect(await (await firstHistory).finished()).toBeNull()
      expect(await (await firstPool).finished()).toBeNull()
      await expect(recentCards(page)).toHaveCount(8)
      const secondPool = poolResponse(page)
      await refreshPulls(page)
      expect(await (await secondPool).finished()).toBeNull()
      await page.clock.runFor(50)
      expect(await recentSignatures(page)).toEqual(publicPulls.map(({ signature }) => signature))

      const thirdPool = poolResponse(page)
      const lateHistory = historyResponse(page, 1)
      await page.clock.fastForward(10_600)
      await expect.poll(() => pages).toEqual([1, 1, 1])
      expect(await (await thirdPool).finished()).toBeNull()
      const continued = historyResponse(page, 2).catch(() => undefined)
      await chooseRecentAccount(
        page,
        exit === "sign out"
          ? null
          : { id: "replacement", address: "BkX7XsGjo89w4eD96Vc3d3RCJDKB3NLxkWdYA5soHea4" },
      )
      oldRead.resolve()
      expect(await (await lateHistory).finished()).toBeNull()
      await expect.soft.poll(() => pages, { timeout: 1800 }).toEqual([1, 1, 1, 2])
      if (pages.includes(2)) expect(await (await continued)?.finished()).toBeNull()
      await notifyRecentSession(page)
      await expect.soft
        .poll(() => recentSignatures(page), { timeout: 1200 })
        .toEqual(expected.map(({ signature }) => signature))
      expect(pages).toEqual([1, 1, 1, 2])
      expect(pools).toBe(3)
      expect(await privatePaints.jsonValue()).toEqual({ paints: 0 })
      expect(await stalePaints.jsonValue()).toEqual({ paints: 0 })
      await operations()
    })
  }

  test(`new public pulls preserve the ticker and reuse the fresh pool on Market at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    await page.emulateMedia({ reducedMotion: "reduce" })
    const operations = await monitorRecentOperations(page)
    const first = Promise.withResolvers<void>()
    const held = Promise.withResolvers<void>()
    const pages: number[] = []
    let pools = 0
    await page.route("**/api/v3/inventory?**", (route) => {
      const count = ++pools === 1 ? 61 : pools === 2 ? 60 : 59
      return route.fulfill({
        json: {
          index: {
            running: pools === 1,
            indexedAt: 1_797_000_000,
            pool: {
              seeded: 100,
              pending: 0,
              availableSerials: Array.from({ length: count }, (_, i) => i + 1),
            },
          },
        },
      })
    })
    await page.route("**/api/v3/events?**", async (route) => {
      const number = Number(new URL(route.request().url()).searchParams.get("page"))
      const read = pages.push(number)
      if (read === 1) await first.promise
      if (number === 2) await held.promise
      return route.fulfill({
        json: { pages: 2, items: read === 3 ? publicPulls : [publicPulls[0]] },
      })
    })
    await installPausedClock(page)
    const firstPool = poolResponse(page)
    const firstHistory = historyResponse(page, 1)
    await page.goto("/?lang=en")
    expect(await (await firstPool).finished()).toBeNull()
    await expect(page.locator("#m-left")).toHaveText("61/100")
    await page.clock.fastForward(6_000)
    first.resolve()
    expect(await (await firstHistory).finished()).toBeNull()
    await expect.poll(() => pages).toEqual([1, 2])
    const secondPool = poolResponse(page)
    await page.clock.fastForward(4_600)
    expect(await (await secondPool).finished()).toBeNull()
    await expect(page.locator("#m-left")).toHaveText("60/100")
    const history = historyResponse(page, 1)
    held.resolve()
    expect(await (await history).finished()).toBeNull()
    await expect(recentCards(page)).toHaveCount(8)
    expect(pages).toEqual([1, 2, 1])
    const before = pools
    const sameDocument = await markDocument(page)
    await page.locator('#main-navigation a[data-locale-path="/market"]').click()
    await expect
      .poll(async () => {
        await page.clock.runFor(50)
        return page.locator("#market-left").textContent()
      })
      .toMatch(/^(60|59) of 100 coins left$/)
    expect(await sameDocument()).toBe(true)
    await page.clock.runFor(50)
    console.info("Market pool reads", { width, before, after: pools })
    expect.soft(pools).toBe(2)
    await expect(page.locator("#market-left")).toHaveText("60 of 100 coins left", { timeout: 1200 })
    await operations()
  })

  for (const scenario of [
    "restarts an interrupted refresh",
    "recovers from a 503 on the final refresh",
    "avoids a duplicate after a 503",
  ]) {
    test(`wallet restoration ${scenario} at ${width}px`, async ({ page }) => {
      test.skip(!process.env.DRAW_ACCOUNT_E2E, "Requires the isolated draw-account fixture")
      const fails = !scenario.startsWith("restarts")
      const nextRefresh = scenario === "avoids a duplicate after a 503"
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
      await page.emulateMedia({ reducedMotion: "reduce" })
      const operations = await monitorRecentOperations(page)
      const mine = pull("5".repeat(88), 210, 20)
      const request = admitted(unopenedRecent.signature, 200)
      const initialRows = [
        mine,
        ...Array.from({ length: fails && width === 390 ? 49 : 7 }, (_, i) =>
          pull(`pending-other-${i}`, fails ? 259 - i : 209 - i, 21 + i),
        ),
      ]
      const stale = pull("discarded-refresh-draw", 199, 29)
      const held = Promise.withResolvers<void>()
      const late = Promise.withResolvers<void>()
      const pages: number[] = []
      let pools = 0
      await recentAccount(page, fixtureWallet, true)
      await savePurchases(page, fixtureWallet, [], [], unopenedRecent)
      await index(
        page,
        () => [],
        () => ++pools <= (nextRefresh ? 2 : 1),
      )
      await page.route("**/api/v3/events?**", async (route) => {
        const number = Number(new URL(route.request().url()).searchParams.get("page"))
        const read = pages.push(number)
        if (read === 1) return route.fulfill({ json: { items: initialRows, pages: 2 } })
        if (read === 2) {
          await held.promise
          return route.fulfill({
            json: { items: fails ? initialRows : [request, publicPulls[0]], pages: 2 },
          })
        }
        if (!fails && read === 3) {
          await late.promise
          return route.fulfill({
            headers: { "x-fixture-history": "interrupted" },
            json: { items: [request, stale, ...publicPulls], pages: 1 },
          })
        }
        if (fails && read === 3 && number === 2) return route.fulfill({ status: 503, json: {} })
        return route.fulfill({
          headers: { "x-fixture-history": "fresh" },
          json: {
            items: fails && number === 1 ? initialRows : [request, ...publicPulls],
            pages: 2,
          },
        })
      })
      await installPausedClock(page)
      const firstPool = poolResponse(page)
      const firstHistory = historyResponse(page, 1)
      await page.goto("/?lang=en")
      expect(await (await firstPool).finished()).toBeNull()
      expect(await (await firstHistory).finished()).toBeNull()
      await expect(page.locator("html")).toHaveAttribute("data-draw-account-started", "true")
      const privatePaints = await expectNoPrivatePaint(page, mine.signature)
      const stalePaints = await expectNoPrivatePaint(page, stale.signature)
      const nextPool = poolResponse(page)
      const response = historyResponse(page, fails ? 1 : 2)
      if (fails) {
        await page.clock.fastForward(10_600)
        await expect.poll(() => pages).toEqual([1, 1])
        await restoreRecentAccount(page)
      } else {
        await page.clock.fastForward(6_000)
        await restoreRecentAccount(page)
        await expect.poll(() => pages).toEqual([1, 2])
        await page.clock.fastForward(4_600)
      }
      expect(await (await nextPool).finished()).toBeNull()
      const nextHistory = fails
        ? historyResponse(page, 2)
        : page.waitForResponse(
            (response) => response.headers()["x-fixture-history"] === "interrupted",
          )
      const resumed = fails
        ? page
            .waitForResponse((response) => response.headers()["x-fixture-history"] === "fresh")
            .catch(() => undefined)
        : undefined
      held.resolve()
      expect(await (await response).finished()).toBeNull()
      if (fails) {
        const failed = await nextHistory
        expect(failed.status()).toBe(503)
        expect(await failed.finished()).toBeNull()
        await notifyRecentSession(page)
        console.info("first 503 and restoration", { width, scenario, pages, pools })
        await expect
          .poll(() => recentSignatures(page), { timeout: 1800 })
          .toEqual(publicPulls.map(({ signature }) => signature))
        expect(await (await resumed)?.finished()).toBeNull()
        expect(pages).toEqual([1, 1, 2, 2])
        if (nextRefresh) {
          const lastPool = poolResponse(page)
          const firstPage = historyResponse(page, 1)
          await page.clock.fastForward(10_600)
          expect(await (await lastPool).finished()).toBeNull()
          expect(await (await firstPage).finished()).toBeNull()
        }
      } else {
        await expect.poll(() => pages).toEqual([1, 2, 1])
        const retried = page
          .waitForResponse((response) => response.headers()["x-fixture-history"] === "fresh")
          .catch(() => undefined)
        await chooseRecentAccount(page, { id: "reader", address: null })
        await chooseRecentAccount(page, { id: "reader", address: fixtureWallet })
        await expect.soft.poll(() => pages, { timeout: 1800 }).toEqual([1, 2, 1, 1])
        if (pages.length === 4) expect(await (await retried)?.finished()).toBeNull()
        late.resolve()
        expect(await (await nextHistory).finished()).toBeNull()
      }
      await notifyRecentSession(page)
      await expect.soft
        .poll(() => recentSignatures(page), { timeout: 1200 })
        .toEqual(publicPulls.map(({ signature }) => signature))
      await page.clock.fastForward(65_000)
      await notifyRecentSession(page)
      console.info("history page reads", { width, scenario, pages, pools })
      expect(pages).toEqual(fails ? (nextRefresh ? [1, 1, 2, 2, 1] : [1, 1, 2, 2]) : [1, 2, 1, 1])
      expect(pools).toBe(nextRefresh ? 3 : 2)
      expect(await privatePaints.jsonValue()).toEqual({ paints: 0 })
      expect(await stalePaints.jsonValue()).toEqual({ paints: 0 })
      await operations()
    })
  }

  test(`new public pulls preserve the ticker after a refresh during paging at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    await page.emulateMedia({ reducedMotion: "reduce" })
    const operations = await monitorRecentOperations(page)
    const second = Promise.withResolvers<void>()
    const third = Promise.withResolvers<void>()
    const pages: number[] = []
    let pools = 0
    const oldest = [
      pull("before-last-refresh-1", 3, 1),
      ...Array.from({ length: 49 }, (_, i) => admitted(`old-request-${i}`, 3)),
    ]
    await index(
      page,
      () => [],
      () => ++pools === 1,
    )
    await page.route("**/api/v3/events?**", async (route) => {
      const number = Number(new URL(route.request().url()).searchParams.get("page"))
      const first = pages.length === 0
      pages.push(number)
      if (number === 2) await second.promise
      if (number === 3) await third.promise
      let items: Row[] = []
      if (number === 1) items = first ? oldest : publicPulls
      if (number === 2) items = [pull("before-last-refresh-2", 2, 2)]
      await route.fulfill({ json: { items, pages: 3 } })
    })
    await installPausedClock(page)
    const firstPool = page.waitForResponse("**/api/v3/inventory?**")
    await page.goto("/?lang=en")
    await expect.poll(() => pages).toEqual([1, 2])
    await expect.poll(() => pools).toBe(1)
    expect(await (await firstPool).finished()).toBeNull()
    await page.clock.fastForward(6_000)
    second.resolve()
    await expect.poll(() => pages).toEqual([1, 2, 3])
    await page.clock.fastForward(4_800)
    await expect.poll(() => pools).toBe(2)
    const response = page.waitForResponse("**/api/v3/events?page=3&**")
    third.resolve()
    expect(await (await response).finished()).toBeNull()
    // The queued read has its own deadline. Let its response paint before advancing past it.
    await expect.soft(row(page, publicPulls[0].signature)).toHaveCount(1, { timeout: 1500 })
    await page.clock.fastForward(90_000)
    await expect.soft(recentCards(page)).toHaveCount(8, { timeout: 1200 })
    console.info("history page reads", {
      width,
      scenario: "last refresh",
      pages,
      pools,
      cards: await recentCards(page).count(),
    })
    expect.soft(pages).toEqual([1, 2, 3, 1])
    expect(pools).toBe(2)
    await operations()
  })

  test(`wallet restoration resumes interrupted paging once at ${width}px`, async ({ page }) => {
    test.skip(!process.env.DRAW_ACCOUNT_E2E, "Requires the isolated draw-account fixture")
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    await page.emulateMedia({ reducedMotion: "reduce" })
    const operations = await monitorRecentOperations(page)
    const open = {
      requestId: "0".repeat(32),
      signature: "4".repeat(88),
      ticket: "6".repeat(44),
      paid: price,
      lastValidBlockHeight: 2000,
      confirmed: true as const,
    }
    const mine = pull("5".repeat(88), 210, 20)
    const request = admitted(open.signature, 200)
    const firstPage = [
      mine,
      ...Array.from({ length: 49 }, (_, i) => pull(`after-request-${i}`, 209, i + 21)),
    ]
    const stale = pull("stale-interrupted-draw", 199, 79)
    const initial = Promise.withResolvers<void>()
    const interrupted = Promise.withResolvers<void>()
    const oldReturned = Promise.withResolvers<void>()
    const pages: number[] = []
    await recentAccount(page, fixtureWallet, true)
    await savePurchases(page, fixtureWallet, [], [], open)
    await index(page, () => [], false)
    await page.route("**/api/v3/events?**", async (route) => {
      const number = Number(new URL(route.request().url()).searchParams.get("page"))
      pages.push(number)
      if (number === 1) {
        await initial.promise
        return route.fulfill({ json: { items: firstPage, pages: 2 } })
      }
      const previous = pages.length === 2
      if (previous) await interrupted.promise
      await route.fulfill({
        json: { items: [request, ...(previous ? [stale] : publicPulls)], pages: 2 },
      })
      if (previous) oldReturned.resolve()
    })
    await page.clock.install()
    const first = page.waitForResponse("**/api/v3/events?**")
    await page.goto("/?lang=en")
    await expect(page.locator("html")).toHaveAttribute("data-draw-account-started", "true")
    const privatePaints = await expectNoPrivatePaint(page, mine.signature)
    const stalePaints = await expectNoPrivatePaint(page, stale.signature)
    initial.resolve()
    expect(await (await first).finished()).toBeNull()
    await page.clock.fastForward(12_100)
    await expect(page.locator("#m-recent .pull-note")).toHaveText("Recent pulls unavailable.")
    expect(pages).toEqual([1])
    await restoreRecentAccount(page)
    await expect.poll(() => pages).toEqual([1, 2])
    for (const address of [null, fixtureWallet]) {
      await page.evaluate((address) => {
        localStorage.setItem(
          "privy:draw-account-fixture",
          JSON.stringify({ id: "reader", address }),
        )
        window.dispatchEvent(new Event("draw-account-test-changed"))
      }, address)
      const walletActions = page.locator('#menu-account [aria-describedby="account-balance"]')
      await expect(walletActions).toHaveCount(address ? 1 : 0)
    }
    interrupted.resolve()
    await oldReturned.promise
    await expect.soft(recentCards(page)).toHaveCount(8, { timeout: 1200 })
    await page.clock.fastForward(60_000)
    await page.evaluate(() => {
      for (let i = 0; i < 3; i++) {
        window.dispatchEvent(new Event("draw-account-test-changed"))
        window.dispatchEvent(new StorageEvent("storage"))
      }
    })
    await recentFrames(page)
    console.info("history page reads", {
      width,
      scenario: "interrupted restoration",
      pages,
      cards: await recentCards(page).count(),
      privatePaints: await privatePaints.jsonValue(),
    })
    expect.soft(pages).toEqual([1, 2, 2])
    expect.soft(await privatePaints.jsonValue()).toEqual({ paints: 0 })
    expect.soft(await stalePaints.jsonValue()).toEqual({ paints: 0 })
    expect
      .soft(
        await recentCards(page).evaluateAll((cards) =>
          cards.map((card) => card.getAttribute("data-signature")),
        ),
      )
      .toEqual(publicPulls.map(({ signature }) => signature))
    await operations()
  })

  for (const delayed of [false, true]) {
    const scenario = delayed
      ? "continues paging after the session resolves"
      : "counts only eligible pulls"
    test(`wallet restoration ${scenario} at ${width}px`, async ({ page }) => {
      test.skip(!process.env.DRAW_ACCOUNT_E2E, "Requires the isolated draw-account fixture")
      const { chain, control } = await serve(page, undefined, { injectSigner: false })
      const signatureRequests = await monitorRecentSignatures(page)
      const open = await chain.startLegacy(price)
      const won = await chain.settle()
      const mine = pull(won.signature, 210, won.position)
      const request = admitted(open.signature, 200)
      const later = publicPulls.map((draw, i) => ({ ...draw, slot: 209 - i }))
      const earlier = publicPulls.map((_, i) => pull(`prior-${i}`, 199 - i, i + 80))
      const start = Promise.withResolvers<void>()
      const pages: number[] = []
      const address = chain.wallet.publicKey.toBase58()
      control.silent.add("getMultipleAccounts")
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
      await page.emulateMedia({ reducedMotion: "reduce" })
      await index(page, () => [], false)
      await page.route("**/api/v3/events?**", async (route) => {
        const number = Number(new URL(route.request().url()).searchParams.get("page"))
        pages.push(number)
        await start.promise
        let items: Row[] = []
        if (number === 1) items = [mine, ...later, ...(delayed ? [] : [request, earlier[0]])]
        if (number === 2) items = delayed ? [request, ...earlier] : earlier.slice(1, 4)
        if (number === 3) items = earlier.slice(4)
        await route.fulfill({ json: { items, pages: 5 } })
      })
      await recentAccount(page, address, delayed)
      await savePurchases(page, address, [], [], open)
      await page.clock.install()
      const first = page.waitForResponse("**/api/v3/events?**")
      await page.goto("/?lang=en")
      await expect(page.locator("html")).toHaveAttribute("data-draw-account-started", "true")
      if (!delayed) await expect(accountTrigger(page)).toBeVisible()
      const privatePaints = await expectNoPrivatePaint(page, mine.signature)
      start.resolve()
      await (await first).finished()
      if (delayed) {
        await page.clock.fastForward(12_100)
        await expect(page.locator("#m-recent .pull-note")).toHaveText("Recent pulls unavailable.")
        expect(pages).toEqual([1])
        await restoreRecentAccount(page)
      }
      await expect.soft(recentCards(page)).toHaveCount(8, { timeout: 1400 })
      await page.evaluate(() => {
        for (let i = 0; i < 3; i++) {
          window.dispatchEvent(new Event("draw-account-test-changed"))
          window.dispatchEvent(new StorageEvent("storage"))
        }
      })
      await recentFrames(page)
      console.info("history page reads", { width, scenario, pages })
      expect.soft(pages).toEqual(delayed ? [1, 2] : [1, 2, 3])
      expect.soft(await privatePaints.jsonValue()).toEqual({ paints: 0 })
      expect
        .soft(
          await recentCards(page).evaluateAll((cards) =>
            cards.map((card) => card.getAttribute("data-signature")),
          ),
        )
        .toEqual(earlier.map(({ signature }) => signature))
      recordRecentOperations(control, await signatureRequests(), chain.calls.sent)
    })
  }

  test(`wallet restoration keeps placeholders and rejects an old account response at ${width}px`, async ({
    page,
  }) => {
    test.skip(!process.env.DRAW_ACCOUNT_E2E, "Requires the isolated draw-account fixture")
    const { chain, control } = await serve(page, undefined, { injectSigner: false })
    const signatureRequests = await monitorRecentSignatures(page)
    const open = await chain.startLegacy(price)
    const won = await chain.settle()
    const buyer = chain.wallet.publicKey.toBase58()
    const previous = "BkX7XsGjo89w4eD96Vc3d3RCJDKB3NLxkWdYA5soHea4"
    const mine = pull(won.signature, 110, won.position)
    const stale = pull("late-from-old-account", 105, 23)
    const request = admitted(open.signature, 109)
    const initial = Promise.withResolvers<void>()
    const late = Promise.withResolvers<void>()
    const pages: number[] = []
    let indexRunning = true
    control.silent.add("getMultipleAccounts")
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    await page.emulateMedia({ reducedMotion: "reduce" })
    await recentAccount(page, previous, true)
    await index(
      page,
      () => [],
      () => indexRunning,
    )
    await page.route("**/api/v3/events?**", async (route) => {
      pages.push(Number(new URL(route.request().url()).searchParams.get("page")))
      const fromPreviousAccount = pages.length === 2
      if (pages.length === 1) await initial.promise
      if (fromPreviousAccount) await late.promise
      await route.fulfill({
        json: {
          pages: 1,
          items: fromPreviousAccount
            ? [mine, request, stale, ...publicPulls]
            : [request, ...publicPulls],
        },
      })
    })
    await installPausedClock(page)
    const firstPool = page.waitForResponse("**/api/v3/inventory?**")
    await page.goto("/?lang=en")
    expect(await (await firstPool).finished()).toBeNull()
    await expect(page.locator("html")).toHaveAttribute("data-draw-account-started", "true")
    await expect(page.locator("#m-recent .sk")).toHaveCount(6)
    initial.resolve()
    await expect(recentCards(page)).toHaveCount(8)
    // Another tab writes an unopened purchase while the current wallet is still unknown.
    await page.evaluate(
      ({ key, value }) => {
        localStorage.setItem(key, value)
        window.dispatchEvent(new StorageEvent("storage", { key, newValue: value }))
      },
      {
        key: purchaseKey(buyer),
        value: JSON.stringify({ open, results: [], refunds: [] }),
      },
    )
    await expect(recentCards(page)).toHaveCount(0)
    await expect.soft(page.locator("#m-recent .sk")).toHaveCount(6, { timeout: 400 })
    await restoreRecentAccount(page)
    await expect(recentCards(page)).toHaveCount(8)
    const selected = await tabToPull(page, 1)
    const previousCard = await selected.elementHandle()
    indexRunning = false
    await page.clock.fastForward(10_600)
    await expect.poll(() => pages).toEqual([1, 1])
    const privatePaints = await expectNoPrivatePaint(page, mine.signature)
    await page.evaluate((address) => {
      localStorage.setItem("privy:draw-account-fixture", JSON.stringify({ id: "buyer", address }))
      window.dispatchEvent(new Event("draw-account-test-changed"))
    }, buyer)
    await expect(pack(page)).toBeVisible()
    expect.soft(await previousCard!.evaluate((card) => card.isConnected)).toBe(false)
    await expect(recentCards(page)).toHaveCount(8)
    const lateResponse = page.waitForResponse("**/api/v3/events?**", { timeout: 15_000 })
    late.resolve()
    expect(await (await lateResponse).finished()).toBeNull()
    await page.clock.runFor(50)
    console.info("history page reads", {
      width,
      scenario: "account change with delayed read",
      pages,
    })
    expect.soft(pages).toEqual([1, 1])
    expect.soft(await privatePaints.jsonValue()).toEqual({ paints: 0 })
    await expect(row(page, stale.signature)).toHaveCount(0, { timeout: 500 })
    recordRecentOperations(control, await signatureRequests(), chain.calls.sent)
  })
}
