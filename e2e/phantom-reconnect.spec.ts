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

async function open(page: Page) {
  const { control } = await serve(page, testChain({ buyer }), { injectSigner: false })
  await servePrivy(page, buyer)
  const asked = await injectPhantom(page, buyer)
  await page.goto("/?lang=en")
  return { asked, control }
}
async function choosePhantom(page: Page) {
  await page.getByRole("button", { name: "SIGN IN", exact: true }).click()
  await modal(page)
    .getByRole("button", { name: /Phantom/ })
    .first()
    .click()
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
      await choosePhantom(page)
      await expect(account(page)).toBeVisible()
      await signOut(page)
      await end(page)
      const before = asked.length
      await choosePhantom(page)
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

  test("a draw after a silent disconnect offers Retry, which connects and asks to sign", async ({
    page,
  }) => {
    const { asked, control } = await open(page)
    await choosePhantom(page)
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
    await choosePhantom(page)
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
    await choosePhantom(page)
    await expect(account(page)).toBeVisible()
    await signOut(page)
    await page.evaluate(() => {
      window.phantomTest.drop("silent")
      window.phantomTest.mode = "fail"
    })
    await choosePhantom(page)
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
  await choosePhantom(page)
  await expect(account(page)).toBeVisible()
  await signOut(page)
  await choosePhantom(page)
  await expect(account(page)).toBeVisible()
  expect(asked).toEqual(["connect", "signMessage", "signMessage"])
})
