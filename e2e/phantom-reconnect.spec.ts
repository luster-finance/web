import { expect, type Page } from "@playwright/test"
import { PublicKey } from "@solana/web3.js"

import { testChain } from "../tests/purchase-fixture"
import { serve } from "./draw-chain"
import { loopback } from "./inside-fetch"
import { app, injectPhantom, phantomUserAgent, servePrivy } from "./phantom"
import { test } from "./test"

const buyer = new PublicKey(new Uint8Array(32).fill(7))
const account = (page: Page) => page.getByRole("button", { name: "Account", exact: true })
const draw = (page: Page) => page.locator("#m-action > button")
const modal = (page: Page) => page.locator("#privy-modal-content")
const toast = (page: Page) => page.locator(".operation-toast")

async function open(page: Page, baseURL: string | undefined, name?: string) {
  const { control } = await serve(page, testChain({ buyer }), { injectSigner: false })
  const service = await servePrivy(page, buyer, { baseURL })
  const asked = await injectPhantom(page, buyer, { name })
  await page.goto("/?lang=en")
  return { asked, control, service }
}
async function chooseWallet(page: Page, name = "Phantom") {
  await page.getByRole("button", { name: "Sign in", exact: true }).click()
  await pickWallet(page, name)
}
async function pickWallet(page: Page, name = "Phantom") {
  const wallet = modal(page)
    .getByRole("button", { name: new RegExp(name) })
    .first()
  const more = modal(page).getByRole("button", { name: "More options" })
  await expect(more).toBeVisible()
  if (!(await wallet.isVisible())) await more.click()
  await wallet.click()
}
const onDevnet = (page: Page) => page.evaluate(() => (window.phantomTest.network = "devnet"))
const logins = (service: string[]) =>
  service.filter((name) => name.endsWith("/authenticate")).length
/** Counts the page loads after this call. */
function countLoads(page: Page) {
  const loads = { count: 0 }
  page.on("load", () => loads.count++)
  return loads
}
async function expectSignedIn(page: Page, asked: string[]) {
  await expect(account(page)).toBeVisible({ timeout: 10_000 })
  await expect(modal(page)).toHaveCount(0)
  await expect(page.locator("#privy-dialog")).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.style.overflow)).toBe("")
  await account(page).click()
  await expect(page.locator("#account-balance")).toHaveText("1.0000 SOL")
  await page.keyboard.press("Escape")
  await page.getByRole("link", { name: "Profile" }).first().click()
  await expect(page).toHaveURL(/\/profile/)
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toHaveCount(0)
  await page.goBack()
  await draw(page).click()
  await expect.poll(() => asked.at(-1)).toBe("signTransaction")
}
async function signOut(page: Page) {
  await account(page).click()
  await page.getByRole("menuitem", { name: "Sign out" }).click()
  await expect(account(page)).toHaveCount(0)
}

for (const [title, override] of [
  ["the public origin opens its public sign-in app", false],
  ["an explicit public app overrides the loopback app", true],
] as const) {
  test(title, async ({ page, baseURL }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium", "Desktop Chromium covers app selection")
    const local = new URL(baseURL!)
    test.skip(!loopback.includes(local.hostname), "This test serves a local build")

    const origin = "https://testnet.luster.finance"
    const publicAppId = "cmxg0cqis00lw0gjtz1oy8b28"
    const asked = await servePrivy(
      page,
      buyer,
      override ? { baseURL, appId: publicAppId } : { baseURL: origin },
    )
    await page.route(`${origin}/**`, async (route) => {
      const { pathname, search } = new URL(route.request().url())
      const upstream = new URL(local.origin)
      upstream.pathname = pathname
      upstream.search = search
      const response = await route.fetch({ url: upstream.href, maxRedirects: 0 })
      await route.fulfill({ response })
    })

    await page.goto(`${origin}/profile?lang=en`)
    await page.locator("#p-wallet").getByRole("button", { name: "Sign in", exact: true }).click()
    const settingsRequest = () => asked.find((request) => request.startsWith("GET /api/v1/apps/"))
    await expect.poll(settingsRequest).toBeDefined()
    expect(settingsRequest()).toBe(`GET /api/v1/apps/${publicAppId}`)
    await expect(modal(page).locator('input[type="email"]')).toBeVisible()
    expect(asked).not.toContain(`GET /api/v1/apps/${app.id}`)
  })
}

test.describe("Phantom's in-app browser", () => {
  test.use({
    userAgent: phantomUserAgent,
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  })

  // Only a request that Phantom refuses as unauthorized connects again.
  const endings: [string, (page: Page) => Promise<unknown>, string[]][] = [
    ["signing out", async () => {}, ["signMessage"]],
    [
      "a disconnect event",
      (page) => page.evaluate(() => window.phantomTest.drop("event")),
      ["connect", "signMessage"],
    ],
    [
      "a silent disconnect",
      (page) => page.evaluate(() => window.phantomTest.drop("silent")),
      ["signMessage refused", "disconnect", "connect", "signMessage"],
    ],
    ["a reload", (page) => page.reload(), ["connect", "signMessage"]],
  ]
  for (const [name, end, requests] of endings) {
    test(`after ${name}, the buyer signs in again and reaches the signature`, async ({
      page,
      baseURL,
    }) => {
      const { asked, control } = await open(page, baseURL)
      await chooseWallet(page)
      await expect(account(page)).toBeVisible()
      await signOut(page)
      await end(page)
      const before = asked.length
      await chooseWallet(page)
      await expect(account(page)).toBeVisible({ timeout: 10_000 })
      // The SDK may first ask for a connection that needs no approval.
      expect(asked.slice(before).filter((what) => what !== "connect if trusted")).toEqual(requests)
      await expect(modal(page)).toHaveCount(0)
      await account(page).click()
      await expect(page.locator("#account-balance")).toHaveText("1.0000 SOL")
      await page.keyboard.press("Escape")
      await draw(page).click()
      await expect.poll(() => asked.at(-1)).toBe("signTransaction")
      expect(control.asked.quote).toBe(1)
      expect(control.asked.sendTransaction).toBeUndefined()
    })
  }

  test("a Phantom on Devnet signs in with one reload", async ({ page, baseURL }) => {
    const { asked, control, service } = await open(page, baseURL)
    await onDevnet(page)
    const loads = countLoads(page)
    await chooseWallet(page)
    await expect.poll(() => loads.count, { timeout: 20_000 }).toBe(1)
    expect(asked).toEqual(["connect", "signMessage for mainnet refused", "signMessage for devnet"])
    await expectSignedIn(page, asked)
    // Time for a second reload.
    await page.waitForTimeout(1_000)
    expect(loads.count).toBe(1)
    expect(logins(service)).toBe(1)
    expect(control.asked.quote).toBe(1)
    expect(control.asked.sendTransaction).toBeUndefined()
  })

  test("a Phantom on Devnet signs in again after a silent disconnect", async ({
    page,
    baseURL,
  }) => {
    const { asked, service } = await open(page, baseURL)
    await chooseWallet(page)
    await expect(account(page)).toBeVisible()
    await signOut(page)
    await onDevnet(page)
    await page.evaluate(() => window.phantomTest.drop("silent"))
    const loads = countLoads(page)
    const before = asked.length
    await chooseWallet(page)
    await expect.poll(() => loads.count, { timeout: 20_000 }).toBe(1)
    expect(asked.slice(before)).toEqual([
      "signMessage refused",
      "disconnect",
      "connect",
      "signMessage for mainnet refused",
      "signMessage for devnet",
    ])
    await expectSignedIn(page, asked)
    expect(loads.count).toBe(1)
    expect(logins(service)).toBe(2)
  })

  test("a silent disconnect that cannot be released still connects again", async ({
    page,
    baseURL,
  }) => {
    const { asked, control } = await open(page, baseURL)
    await chooseWallet(page)
    await expect(account(page)).toBeVisible()
    await page.evaluate(() => {
      window.phantomTest.drop("silent")
      window.phantomTest.disconnect = "fails"
    })
    await draw(page).click()
    await expect(toast(page)).toContainText("Couldn’t connect your wallet.", { timeout: 10_000 })
    const before = asked.length
    await toast(page).getByRole("button", { name: "Retry" }).click()
    await expect.poll(() => asked.at(-1)).toBe("signTransaction")
    expect(asked.slice(before)).toEqual(["connect", "signTransaction"])
    expect(control.asked.sendTransaction).toBeUndefined()
  })

  test("a guest's draw waits for another press after a Devnet sign-in", async ({
    page,
    baseURL,
  }) => {
    const { asked, control } = await open(page, baseURL)
    await onDevnet(page)
    const loads = countLoads(page)
    await draw(page).click()
    await pickWallet(page)
    await expect.poll(() => loads.count, { timeout: 20_000 }).toBe(1)
    await expect(account(page)).toBeVisible({ timeout: 10_000 })
    // Time for the first press to go on.
    await page.waitForTimeout(1_000)
    expect(asked).not.toContain("signTransaction")
    expect(control.asked.quote).toBeUndefined()
    await expectSignedIn(page, asked)
    expect(control.asked.quote).toBe(1)
    expect(control.asked.sendTransaction).toBeUndefined()
  })

  test("a Devnet sign-in that ends after the window closed shows the buyer signed in", async ({
    page,
    baseURL,
  }) => {
    const { asked } = await open(page, baseURL)
    // The same buyer signed out here before.
    await chooseWallet(page)
    await expect(account(page)).toBeVisible()
    await signOut(page)
    await onDevnet(page)
    const loads = countLoads(page)
    const answer = Promise.withResolvers<void>()
    const sent = Promise.withResolvers<void>()
    await page.route("**/api/v1/siws/authenticate", async (route) => {
      if (route.request().method() === "POST") {
        sent.resolve()
        await answer.promise
      }
      await route.fallback()
    })
    await chooseWallet(page)
    await sent.promise
    await modal(page).getByRole("button", { name: "close modal" }).click()
    await expect(modal(page)).toHaveCount(0)
    answer.resolve()
    await expect.poll(() => loads.count, { timeout: 20_000 }).toBe(1)
    await expectSignedIn(page, asked)
    expect(loads.count).toBe(1)
  })

  test("a Devnet sign-in that the service refuses does not reload", async ({ page, baseURL }) => {
    await open(page, baseURL)
    await onDevnet(page)
    const loads = countLoads(page)
    await page.route("**/api/v1/siws/authenticate", (route) =>
      route.request().method() === "POST"
        ? route.fulfill({
            status: 401,
            headers: {
              "access-control-allow-origin": new URL(page.url()).origin,
              "access-control-allow-credentials": "true",
            },
            json: { error: "Invalid signature" },
          })
        : route.fallback(),
    )
    await chooseWallet(page)
    await expect(modal(page).getByRole("button", { name: "Retry" })).toBeVisible({
      timeout: 10_000,
    })
    await page.waitForTimeout(1_000)
    expect(loads.count).toBe(0)
    await expect(account(page)).toHaveCount(0)
  })

  test("a buyer who declines the message is not asked again", async ({ page, baseURL }) => {
    const { asked, service } = await open(page, baseURL)
    await page.evaluate(() => (window.phantomTest.sign = "decline"))
    await chooseWallet(page)
    await expect(modal(page).getByRole("button", { name: "Retry" })).toBeVisible()
    expect(asked).toEqual(["connect", "signMessage"])
    expect(logins(service)).toBe(0)
  })

  test("a Devnet message answered after the window closed signs nobody in", async ({
    page,
    baseURL,
  }) => {
    const { asked, service } = await open(page, baseURL)
    await onDevnet(page)
    await page.evaluate(() => (window.phantomTest.sign = "hold"))
    await chooseWallet(page)
    await expect.poll(() => asked.at(-1)).toBe("signMessage for devnet")
    await modal(page).getByRole("button", { name: "close modal" }).click()
    await expect(modal(page)).toHaveCount(0)
    await page.getByRole("button", { name: "Sign in", exact: true }).click()
    await expect(modal(page)).toBeVisible()
    await page.evaluate(() => {
      window.phantomTest.sign = "approve"
      window.phantomTest.answer()
    })
    // Time for a late sign-in to reach the service or close the new window.
    await page.waitForTimeout(1_000)
    expect(logins(service)).toBe(0)
    await expect(modal(page)).toBeVisible()
    await expect(account(page)).toHaveCount(0)
  })

  test("a draw after a silent disconnect offers Retry, which connects and asks to sign", async ({
    page,
    baseURL,
  }) => {
    const { asked, control } = await open(page, baseURL)
    await chooseWallet(page)
    await expect(account(page)).toBeVisible()
    await page.evaluate(() => window.phantomTest.drop("silent"))
    await draw(page).click()
    await expect(toast(page)).toContainText("Couldn’t connect your wallet.", { timeout: 10_000 })
    await expect(toast(page)).toContainText("You weren’t charged for the draw.")
    const before = asked.length
    await toast(page).getByRole("button", { name: "Retry" }).click()
    await expect.poll(() => asked.at(-1)).toBe("signTransaction")
    expect(asked.slice(before)).toEqual(["connect", "signTransaction"])
    expect(control.asked.sendTransaction).toBeUndefined()
  })

  test("a draw that cannot connect again says so and can be retried", async ({ page, baseURL }) => {
    const { asked, control } = await open(page, baseURL)
    await chooseWallet(page)
    await expect(account(page)).toBeVisible()
    await page.evaluate(() => {
      window.phantomTest.drop("silent")
      window.phantomTest.mode = "fail"
    })
    await draw(page).click()
    const retry = toast(page).getByRole("button", { name: "Retry" })
    await expect(retry).toBeVisible({ timeout: 10_000 })
    await retry.click()
    await expect.poll(() => asked.at(-1)).toBe("connect")
    await expect(toast(page)).toContainText("Couldn’t connect your wallet.")
    await page.evaluate(() => (window.phantomTest.mode = "approve"))
    await retry.click()
    await expect.poll(() => asked.at(-1)).toBe("signTransaction")
    expect(control.asked.sendTransaction).toBeUndefined()
  })

  test("a refused reconnection says what to do and can be retried", async ({ page, baseURL }) => {
    const { asked, control } = await open(page, baseURL)
    await chooseWallet(page)
    await expect(account(page)).toBeVisible()
    await signOut(page)
    await page.evaluate(() => {
      window.phantomTest.drop("silent")
      window.phantomTest.mode = "fail"
    })
    await chooseWallet(page)
    const retry = modal(page).getByRole("button", { name: "Retry" })
    await expect(retry).toBeVisible({ timeout: 10_000 })
    await expect(modal(page)).toContainText("try connecting again")
    await page.evaluate(() => (window.phantomTest.mode = "approve"))
    await retry.click()
    await expect(account(page)).toBeVisible()
    expect(asked.at(-1)).toBe("signMessage")
    expect(control.asked.quote).toBeUndefined()
  })
})

test("a desktop Phantom extension keeps its connection when the buyer signs in again", async ({
  page,
  baseURL,
}) => {
  test.skip(!!test.info().project.use.isMobile, "Desktop only")
  const { asked } = await open(page, baseURL)
  await chooseWallet(page)
  await expect(account(page)).toBeVisible()
  await signOut(page)
  await chooseWallet(page)
  await expect(account(page)).toBeVisible()
  expect(asked).toEqual(["connect", "signMessage", "signMessage"])
})

for (const name of ["Solflare", "Jupiter"]) {
  test(`${name} signs in with one message, and gets no second one`, async ({ page, baseURL }) => {
    const { asked, service } = await open(page, baseURL, name)
    await onDevnet(page)
    await chooseWallet(page, name)
    await expect(modal(page).getByRole("button", { name: "Retry" })).toBeVisible({
      timeout: 10_000,
    })
    expect(asked).toEqual(["connect", "signMessage for mainnet refused"])
    await page.evaluate(() => (window.phantomTest.network = "mainnet"))
    await modal(page).getByRole("button", { name: "Retry" }).click()
    await expect(account(page)).toBeVisible({ timeout: 10_000 })
    expect(asked.slice(2)).toEqual(["signMessage"])
    expect(logins(service)).toBe(1)
  })
}

test("a draw declined in Solflare keeps the usual notice and the connection", async ({
  page,
  baseURL,
}) => {
  const { asked, control } = await open(page, baseURL, "Solflare")
  await chooseWallet(page, "Solflare")
  await expect(account(page)).toBeVisible({ timeout: 10_000 })
  await page.evaluate(() => (window.phantomTest.sign = "decline"))
  await draw(page).click()
  await expect(toast(page)).toContainText("Luster runs on Solana Devnet.", { timeout: 10_000 })
  await expect(toast(page)).not.toContainText("Couldn’t connect your wallet.")
  await page.evaluate(() => (window.phantomTest.sign = "approve"))
  await draw(page).click()
  await expect.poll(() => asked.length).toBe(4)
  expect(asked).toEqual(["connect", "signMessage", "signTransaction", "signTransaction"])
  expect(control.asked.sendTransaction).toBeUndefined()
})

test("email signs in without asking a wallet", async ({ page, baseURL }) => {
  const { asked } = await open(page, baseURL)
  await page.getByRole("button", { name: "Sign in", exact: true }).click()
  await modal(page).locator("input[type=email]").fill("buyer@example.com")
  await page.keyboard.press("Enter")
  await modal(page).locator("input[name=code-0]").click()
  await page.keyboard.type("123456")
  await expect(account(page)).toBeVisible({ timeout: 10_000 })
  expect(asked).toEqual([])
})
