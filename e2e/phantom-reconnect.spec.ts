import { expect, test, type Page } from "@playwright/test"
import { PublicKey } from "@solana/web3.js"

import { testChain } from "../tests/purchase-fixture"
import { serve } from "./draw-chain"
import { injectPhantom, phantomUserAgent, servePrivy } from "./phantom"

const buyer = new PublicKey(new Uint8Array(32).fill(7))
const account = (page: Page) => page.getByRole("button", { name: "Account", exact: true })
const draw = (page: Page) => page.locator("#m-action > button")
const modal = (page: Page) => page.locator("#privy-modal-content")
const toast = (page: Page) => page.locator(".operation-toast")

async function open(page: Page, name?: string) {
  const { control } = await serve(page, testChain({ buyer }), { injectSigner: false })
  const service = await servePrivy(page, buyer)
  const asked = await injectPhantom(page, buyer, { name })
  await page.goto("/?lang=en")
  return { asked, control, service }
}
async function chooseWallet(page: Page, name = "Phantom") {
  await page.getByRole("button", { name: "SIGN IN", exact: true }).click()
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
/** The provider started again: the balance, the draw and Profile work as after any sign-in. */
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
  await expect(page.getByRole("button", { name: "SIGN IN", exact: true })).toHaveCount(0)
  await page.goBack()
  await draw(page).click()
  await expect.poll(() => asked.at(-1)).toBe("signTransaction")
}
async function signOut(page: Page) {
  await account(page).click()
  await page.getByRole("menuitem", { name: "Sign out" }).click()
  await expect(account(page)).toHaveCount(0)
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
    test(`after ${name}, the buyer signs in again and reaches the signature`, async ({ page }) => {
      const { asked, control } = await open(page)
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

  test("a Phantom on Devnet signs in, and signs in again after a silent disconnect", async ({
    page,
  }) => {
    const { asked, control, service } = await open(page)
    await onDevnet(page)
    await chooseWallet(page)
    await expect(account(page)).toBeVisible({ timeout: 10_000 })
    await expect(modal(page)).toHaveCount(0)
    const once = ["signMessage for mainnet refused", "signMessage for devnet"]
    expect(asked).toEqual(["connect", ...once])
    expect(logins(service)).toBe(1)
    await signOut(page)
    await page.evaluate(() => window.phantomTest.drop("silent"))
    const before = asked.length
    await chooseWallet(page)
    await expectSignedIn(page, asked)
    expect(asked.slice(before)).toEqual([
      "signMessage refused",
      "disconnect",
      "connect",
      ...once,
      "signTransaction",
    ])
    expect(logins(service)).toBe(2)
    expect(control.asked.quote).toBe(1)
    expect(control.asked.sendTransaction).toBeUndefined()
  })

  test("a silent disconnect that cannot be released still connects again", async ({ page }) => {
    const { asked, control } = await open(page)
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

  test("a guest's draw goes on to the signature after a Devnet sign-in", async ({ page }) => {
    const { asked, control, service } = await open(page)
    await onDevnet(page)
    await draw(page).click()
    await pickWallet(page)
    await expect.poll(() => asked.at(-1), { timeout: 20_000 }).toBe("signTransaction")
    expect(asked).toEqual([
      "connect",
      "signMessage for mainnet refused",
      "signMessage for devnet",
      "signTransaction",
    ])
    await expect(modal(page)).toHaveCount(0)
    expect(logins(service)).toBe(1)
    expect(control.asked.quote).toBe(1)
    expect(control.asked.sendTransaction).toBeUndefined()
  })

  test("a window opened after a closed sign-in stays open when that sign-in ends", async ({
    page,
  }) => {
    const { asked } = await open(page)
    await onDevnet(page)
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
    await page.getByRole("button", { name: "SIGN IN", exact: true }).click()
    await expect(modal(page)).toBeVisible()
    answer.resolve()
    // Time for the late answer to close the window.
    await page.waitForTimeout(1_000)
    await expect(modal(page)).toBeVisible()
    await page.keyboard.press("Escape")
    await expectSignedIn(page, asked)
  })

  test("a sign-out while the session is read again ends signed out", async ({ page }) => {
    await open(page)
    await onDevnet(page)
    const read = Promise.withResolvers<void>()
    const asked = Promise.withResolvers<void>()
    await page.route("**/api/v1/sessions", async (route) => {
      if (route.request().method() === "POST") asked.resolve()
      await read.promise
      await route.fallback()
    })
    await chooseWallet(page)
    await asked.promise
    await account(page).click()
    await page.getByRole("menuitem", { name: "Sign out" }).click()
    read.resolve()
    await expect(page.getByRole("button", { name: "SIGN IN", exact: true })).toBeVisible()
    // Time for a late answer to sign the buyer in again.
    await page.waitForTimeout(1_000)
    await expect(account(page)).toHaveCount(0)
    await page.reload()
    await expect(page.getByRole("button", { name: "SIGN IN", exact: true })).toBeVisible()
    await expect(account(page)).toHaveCount(0)
  })

  for (const signsOut of [false, true]) {
    test(`a failed session read reloads the page once, ${signsOut ? "signed out" : "signed in"}`, async ({
      page,
    }) => {
      const { asked } = await open(page)
      await onDevnet(page)
      let loads = 0
      let failed = 0
      page.on("load", () => loads++)
      await page.route("**/api/v1/sessions", (route) => {
        if (loads || route.request().method() !== "POST") return route.fallback()
        failed++
        return route.abort()
      })
      await chooseWallet(page)
      await expect(account(page)).toBeVisible({ timeout: 10_000 })
      await expect.poll(() => failed).toBeGreaterThan(0)
      if (signsOut) {
        await account(page).click()
        await page.getByRole("menuitem", { name: "Sign out" }).click()
      }
      await expect.poll(() => loads, { timeout: 20_000 }).toBe(1)
      if (signsOut) {
        await expect(page.getByRole("button", { name: "SIGN IN", exact: true })).toBeVisible()
        await expect(account(page)).toHaveCount(0)
      } else await expectSignedIn(page, asked)
      expect(loads).toBe(1)
    })
  }

  test("a failed session read does not reload the page during a purchase", async ({ page }) => {
    const { asked } = await open(page)
    await onDevnet(page)
    let loads = 0
    page.on("load", () => loads++)
    await page.route("**/api/v1/sessions", (route) =>
      route.request().method() === "POST" ? route.abort() : route.fallback(),
    )
    await chooseWallet(page)
    await expect(account(page)).toBeVisible({ timeout: 10_000 })
    // The wallet's signature request stays open.
    await draw(page).click()
    await expect.poll(() => asked.at(-1)).toBe("signTransaction")
    await page.waitForTimeout(12_000)
    expect(loads).toBe(0)
  })

  test("a session started on Devnet survives a reload", async ({ page }) => {
    const { asked } = await open(page)
    await onDevnet(page)
    await chooseWallet(page)
    await expect(account(page)).toBeVisible({ timeout: 10_000 })
    await page.reload()
    await expectSignedIn(page, asked)
  })

  test("a buyer who declines the message is not asked again", async ({ page }) => {
    const { asked, service } = await open(page)
    await page.evaluate(() => (window.phantomTest.sign = "decline"))
    await chooseWallet(page)
    await expect(modal(page).getByRole("button", { name: "Retry" })).toBeVisible()
    expect(asked).toEqual(["connect", "signMessage"])
    expect(logins(service)).toBe(0)
  })

  test("a Devnet message answered after the window closed signs nobody in", async ({ page }) => {
    const { asked, service } = await open(page)
    await onDevnet(page)
    await page.evaluate(() => (window.phantomTest.sign = "hold"))
    await chooseWallet(page)
    await expect.poll(() => asked.at(-1)).toBe("signMessage for devnet")
    await modal(page).getByRole("button", { name: "close modal" }).click()
    await expect(modal(page)).toHaveCount(0)
    await page.getByRole("button", { name: "SIGN IN", exact: true }).click()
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
  }) => {
    const { asked, control } = await open(page)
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

  test("a draw that cannot connect again says so and can be retried", async ({ page }) => {
    const { asked, control } = await open(page)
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

  test("a refused reconnection says what to do and can be retried", async ({ page }) => {
    const { asked, control } = await open(page)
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
}) => {
  test.skip(!!test.info().project.use.isMobile, "Desktop only")
  const { asked } = await open(page)
  await chooseWallet(page)
  await expect(account(page)).toBeVisible()
  await signOut(page)
  await chooseWallet(page)
  await expect(account(page)).toBeVisible()
  expect(asked).toEqual(["connect", "signMessage", "signMessage"])
})

for (const name of ["Solflare", "Jupiter"]) {
  test(`${name} signs in with one message, and gets no second one`, async ({ page }) => {
    const { asked, service } = await open(page, name)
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

test("a draw declined in Solflare keeps the usual notice and the connection", async ({ page }) => {
  const { asked, control } = await open(page, "Solflare")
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

test("email signs in without asking a wallet", async ({ page }) => {
  const { asked } = await open(page)
  await page.getByRole("button", { name: "SIGN IN", exact: true }).click()
  await modal(page).locator("input[type=email]").fill("buyer@example.com")
  await page.keyboard.press("Enter")
  await modal(page).locator("input[name=code-0]").click()
  await page.keyboard.type("123456")
  await expect(account(page)).toBeVisible({ timeout: 10_000 })
  expect(asked).toEqual([])
})
