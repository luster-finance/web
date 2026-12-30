import { expect, type Page } from "@playwright/test"

import type { Events } from "../src/v3/types"
import { price, serve } from "./draw-chain"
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

async function index(page: Page, rows: () => Row[]) {
  await page.route("**/api/v3/events?**", (route) =>
    route.fulfill({ json: { items: rows(), pages: 1 } }),
  )
  await page.route("**/api/v3/inventory?**", (route) =>
    route.fulfill({
      json: {
        index: {
          running: true,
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

async function waitOnPage(page: Page) {
  await pack(page).getByRole("button", { name: "Skip" }).click()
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
    await page.clock.install()
    await connect(page)
    await expect(row(page, original.signature)).toHaveCount(1)
    await action(page).getByRole("button").click()
    await expect.poll(() => chain.calls.sent).toBe(1)
    const purchaseSlot = chain.slot()
    const key = purchaseKey(chain.wallet.publicKey.toBase58())
    const purchaseSignature = await page.evaluate(
      (key) => JSON.parse(localStorage.getItem(key)!).open.signature as string,
      key,
    )
    await waitOnPage(page)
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
    await returned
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
      await page.clock.fastForward(16_000)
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
    console.info("mock operations", { signatures: signed.length, purchases: chain.calls.sent })
    expect([signed.length, chain.calls.sent]).toEqual([1, 1])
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
    await expect(page.locator("#m-recent .sk")).toHaveCount(6)
    if (reason === "signed out") {
      await page.evaluate(() => {
        localStorage.removeItem("privy:draw-account-fixture")
        window.dispatchEvent(new Event("draw-account-test-changed"))
      })
    } else {
      await page.clock.fastForward(12_100)
    }
    await expect(row(page, publicPull.signature)).toHaveCount(1)
  }
  console.info("mock operations", { signatures: signed.length, purchases: chain.calls.sent })
  expect([signed.length, chain.calls.sent]).toEqual([0, 0])
})
