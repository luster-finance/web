import { expect, type Page } from "@playwright/test"

import { drawPrice } from "../src/gacha/draw-price"
import { sol } from "../src/gacha/purchase-view"
import { serve } from "./draw-chain"
import { firstWallet, useTestWallet } from "./read-only-wallet"
import { markDocument } from "./same-document"
import { headerMenu as accountMenu, openLanguageMenu } from "./site-menu"
import { test } from "./test"

const secondWallet = "SysvarRent111111111111111111111111111111111"
const clip = (address: string) => address.slice(0, 4) + "…" + address.slice(-4)

async function navigate(page: Page, to: "/" | "/market" | "/profile") {
  await page.locator(`#main-navigation a[data-locale-path="${to}"]`).click()
}

test("a failed sign-in gives one localized error and supports a new attempt", async ({ page }) => {
  await useTestWallet(page)
  await page.goto("/market?lang=ja&signer=injected")
  await page.evaluate(() => sessionStorage.setItem("shell-test-chain", "solana:mainnet"))
  await page.locator(".account .sign-in").click()
  const alert = page.getByRole("alert").filter({ hasText: "ログインできませんでした" })
  await expect(alert).toBeVisible({ timeout: 4000 })
  await expect(alert).toHaveCount(1)
  await page.evaluate(() => sessionStorage.removeItem("shell-test-chain"))
  await page.getByRole("button", { name: "もう一度", exact: true }).click()
  await expect(page.locator(".account-trigger")).toBeVisible()
  await expect(alert).toHaveCount(0)
})

test("internal commits retain the header and wallet, with native history and links", async ({
  page,
}) => {
  await useTestWallet(page)
  await page.route("https://api.devnet.solana.com/**", (route) =>
    route.fulfill({ json: { result: { value: 42000000 } } }),
  )
  await page.goto("/?lang=ja&signer=injected")
  await page.locator(".account .sign-in").click()
  const account = page.locator(".account-trigger")
  await expect(account).toBeVisible()
  await page.evaluate(() => {
    const header = document.querySelector(".site-header") as HTMLElement
    const address = header.querySelector(".account-trigger") as HTMLElement
    header.dataset.identity = "header"
    address.dataset.identity = "address"
  })
  const sameDocument = await markDocument(page)
  const assertShell = async () => {
    await expect(page.locator(".site-header")).toHaveAttribute("data-identity", "header")
    await expect(account).toHaveAttribute("data-identity", "address")
    await expect(account).toBeVisible()
    expect(await sameDocument()).toBe(true)
    await expect(page.locator("html")).toHaveAttribute("lang", "ja")
  }
  await navigate(page, "/market")
  await expect(page).toHaveURL(/\/market\?lang=ja$/)
  await assertShell()
  const coin = page.locator(".market-catalog a.prize").first()
  const href = await coin.getAttribute("href")
  await coin.click()
  await expect(page).toHaveURL(new RegExp("/coins/\\d+\\?lang=ja$"))
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    "href",
    new RegExp(href!.replace("?", "\\?") + "$"),
  )
  await assertShell()
  await navigate(page, "/profile")
  await expect(page).toHaveTitle(/プロフィール/)
  await assertShell()
  await page.goBack()
  await expect(page.locator("#coin-page .coin-view")).toBeVisible()
  await assertShell()
  await page.goForward()
  await expect(page).toHaveTitle(/プロフィール/)
  await assertShell()

  const popupEvent = page.waitForEvent("popup")
  const market = page.locator('#main-navigation a[data-locale-path="/market"]')
  await market.evaluate((link) => link.setAttribute("target", "_blank"))
  await market.click()
  const popup = await popupEvent
  await expect(popup).toHaveURL(/\/market\?lang=ja$/)
  await popup.close()
  await expect(page).toHaveTitle(/プロフィール/)
})

test("menu reads on demand and old account replies cannot outlive sign-out", async ({ page }) => {
  await useTestWallet(page)
  const pendingOwner = Promise.withResolvers<void>()
  let slowOwners = 0
  let reads = 0
  await page.route("https://api.devnet.solana.com/**", async (route) => {
    const { id, method } = route.request().postDataJSON()
    if (method === "getBalance") reads++
    const result = method === "getBalance" ? { value: 42000000 } : 3_000_000
    await route.fulfill({ json: { jsonrpc: "2.0", id, result } })
  })
  await page.route("**/api/v3/inventory?**", async (route) => {
    const owner = new URL(route.request().url()).searchParams.get("owner")
    if (owner === firstWallet) {
      slowOwners++
      await pendingOwner.promise
    }
    await route.fulfill({ json: { index: {}, items: [], pages: 1, total: 0 } })
  })
  try {
    await page.goto("/market?lang=en&signer=injected")
    const signIn = page.locator(".account .sign-in")
    await signIn.click()
    const account = page.locator(".account-trigger")
    await expect(account).toBeVisible()
    expect(reads).toBe(0)
    await account.click()
    const menu = accountMenu(page)
    await expect(menu).toContainText(clip(firstWallet))
    const copy = menu.getByRole("menuitem", { name: "Copy address" })
    await expect(copy).toBeFocused()
    await page.keyboard.press("ArrowDown")
    await expect(menu.getByRole("menuitem", { name: "Add SOL" })).toBeFocused()
    await expect(menu.getByText("0.0420 SOL")).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(menu).toBeHidden()
    await expect(account).toBeFocused()
    await account.click()
    await copy.click()
    await expect(page.locator(".operation-toast").getByRole("status")).toContainText(
      "Address copied",
    )
    expect(await page.evaluate(() => sessionStorage.getItem("shell-test-copy"))).toBe(firstWallet)
    await expect(menu).toBeHidden()
    await account.click()
    await menu.getByRole("menuitem", { name: "Add SOL" }).click()
    const deposit = page.getByRole("dialog", { name: "Add SOL" })
    await expect(deposit).toBeVisible()
    await deposit.locator(".sheet-close").click()
    await expect(deposit).toBeHidden()

    await navigate(page, "/profile")
    await expect.poll(() => slowOwners).toBe(1)
    await account.click()
    await menu.getByRole("menuitem", { name: "Sign out" }).click()
    await expect(signIn).toBeVisible()
    await expect(page.locator("#p-wallet")).toContainText("Not signed in")
    await expect(page).toHaveURL(/\/profile\?lang=en$/)
    pendingOwner.resolve()
    await page.goBack()
    await expect(signIn).toBeVisible()
    await page.goForward()
    await expect(page.locator("#p-wallet")).toContainText("Not signed in")

    await page.evaluate((next) => {
      sessionStorage.setItem("shell-test-wallet", next)
      sessionStorage.setItem("shell-test-chain", "solana:mainnet")
    }, secondWallet)
    await signIn.click()
    await expect
      .poll(() => page.evaluate(() => sessionStorage.getItem("shell-test-connected")))
      .toBe("solana:mainnet")
    await expect(signIn).toBeVisible()
    const signInFailure = page.locator(".operation-toast").filter({ hasText: "Couldn’t sign in." })
    await expect(signInFailure.getByRole("alert")).toHaveText("Couldn’t sign in.")
    await page.evaluate(() => sessionStorage.removeItem("shell-test-chain"))
    const secondOwner = page.waitForRequest(
      (request) => new URL(request.url()).searchParams.get("owner") === secondWallet,
    )
    await signInFailure.getByRole("button", { name: "Retry" }).click()
    await secondOwner
    await account.click()
    await expect(accountMenu(page)).toContainText(clip(secondWallet))
    await page.keyboard.press("Escape")
    await expect(page.locator("#p-coins")).toContainText("No coins yet")
  } finally {
    pendingOwner.resolve()
  }
})

test("Profile never shows the last wallet's coins after sign-out or a wallet switch", async ({
  page,
}) => {
  await useTestWallet(page)
  await page.route("https://api.devnet.solana.com/**", (route) =>
    route.fulfill({ json: { result: { value: 42000000 } } }),
  )
  const second = Promise.withResolvers<void>()
  const coins = { [firstWallet]: "Ismara Dolphin Nymph", [secondWallet]: "Theron Owl" }
  await page.route("**/api/v3/inventory?*", async (route) => {
    const owner = new URL(route.request().url()).searchParams.get("owner")
    if (owner === secondWallet) await second.promise
    const serial = owner === firstWallet ? 59 : owner === secondWallet ? 1 : null
    const items = serial ? [{ serial }] : []
    await route.fulfill({ json: { index: {}, items, pages: 1, total: items.length } })
  })
  // Every name the list shows in any frame, including one that is replaced before the next step.
  await page.addInitScript(() => {
    const names: string[] = []
    Object.assign(window, { shownNames: names })
    const sample = () => {
      for (const name of document.querySelectorAll("#p-coins .prize-name"))
        if (name.getClientRects().length) names.push(name.textContent)
      requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  })
  const shown = () =>
    page.evaluate(() => (window as unknown as { shownNames: string[] }).shownNames.splice(0))
  await page.goto("/profile?lang=en&signer=injected")
  const signIn = page.locator(".account .sign-in")
  const avatar = page.locator(".account-trigger .account-avatar > div")
  await signIn.click()
  await expect(page.locator("#p-coins")).toContainText(coins[firstWallet])
  await expect(avatar).toBeVisible()
  const firstAvatar = await avatar.innerHTML()
  await navigate(page, "/market")
  await navigate(page, "/profile")
  await expect(page.locator("#p-coins")).toContainText(coins[firstWallet])
  await expect.poll(() => avatar.innerHTML()).toBe(firstAvatar)

  await navigate(page, "/market")
  await expect(page).toHaveURL(/\/market\?/)
  await page.locator(".account-trigger").click()
  await page.getByRole("menuitem", { name: "Sign out" }).click()
  await expect(signIn).toBeVisible()
  await expect(avatar).toHaveCount(0)
  await shown()
  await navigate(page, "/profile")
  await expect(page.locator("#p-wallet")).toContainText("Not signed in")
  expect(await shown()).toEqual([])

  await navigate(page, "/market")
  await page.evaluate((next) => sessionStorage.setItem("shell-test-wallet", next), secondWallet)
  await signIn.click()
  await expect(avatar).toBeVisible()
  expect(await avatar.innerHTML()).not.toBe(firstAvatar)
  await navigate(page, "/profile")
  await expect(page.locator("#p-wallet")).toContainText(secondWallet.slice(0, 4))
  second.resolve()
  await expect(page.locator("#p-coins")).toContainText(coins[secondWallet])
  expect(await shown()).not.toContain(coins[firstWallet])
})

test("history restores the chosen locale, canonical URL and internal links", async ({ page }) => {
  await page.goto("/?lang=en")
  const sameDocument = await markDocument(page)
  await navigate(page, "/market")
  // Back restores Market only after the router has committed its history entry.
  await expect(page).toHaveURL("/market?lang=en")
  await page.locator("#content:not([data-pending]) .market-catalog a.prize").first().click()
  await expect(page).toHaveURL(/\/coins\/\d+\?lang=en$/)
  const coinPath = new URL(page.url()).pathname
  await openLanguageMenu(page)
  await page.locator("#site-menu-panel").getByRole("menuitem", { name: "日本語" }).click()

  const check = async (path: string, lang: "en" | "ja") => {
    await expect(page).toHaveURL(path + "?lang=" + lang)
    await expect(page.locator("html")).toHaveAttribute("lang", lang)
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      "https://testnet.luster.finance" + path + "?lang=" + lang,
    )
    const profile = page.locator('#main-navigation a[data-locale-path="/profile"]')
    await expect(profile).toHaveJSProperty(
      "href",
      new URL("/profile?lang=" + lang, page.url()).href,
    )
    await expect(profile).toHaveText(lang === "en" ? "Profile" : "マイページ")
    expect(await sameDocument()).toBe(true)
  }
  await check(coinPath, "ja")
  await page.goBack()
  await check("/market", "en")
  await page.goForward()
  await check(coinPath, "ja")
  await navigate(page, "/profile")
  await check("/profile", "ja")
  await navigate(page, "/")
  await check("/", "ja")
  await expect(page.locator("#m-price")).toHaveText(sol(drawPrice()!))
})

test("the menu on a phone shows an initial focus ring for keyboard users", async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile)
  await page.setViewportSize({ width: 360, height: 780 })
  await useTestWallet(page)
  await page.route("https://api.devnet.solana.com/**", (route) =>
    route.fulfill({ json: { result: { value: 42000000 } } }),
  )
  await page.goto("/market?lang=en&signer=injected")
  await page.locator(".account .sign-in").tap()
  const trigger = page.locator(".account-trigger")
  const menu = accountMenu(page)
  const copy = menu.getByRole("menuitem", { name: "Copy address" })
  await trigger.tap()
  await expect(copy).toBeFocused()
  await expect(copy).toHaveCSS("outline-style", "none")
  await trigger.tap()
  await expect(menu).toBeHidden()
  await expect(trigger).toBeFocused()

  await trigger.press("Enter")
  await expect(copy).toBeFocused()
  await expect(copy).toHaveCSS("outline-style", "solid")
  await page.keyboard.press("Escape")
  await expect(menu).toBeHidden()
  await expect(trigger).toBeFocused()
  await expect(trigger).toHaveCSS("outline-style", "solid")
})

test.describe("Add SOL on a touch viewport", () => {
  test.use({ hasTouch: true })

  for (const width of [390, 360]) {
    test(`Add SOL tracks input and restores focus at ${width}px`, async ({ page, browserName }) => {
      const linkTab = browserName === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab"
      await page.setViewportSize({ width, height: 844 })
      const { control } = await serve(page)
      control.balance = 0
      await page.goto("/?lang=en&signer=injected")
      await page.locator(".account .sign-in").tap()
      const trigger = page.getByRole("button", { name: "Account" })
      const menu = accountMenu(page)
      const add = menu.getByRole("menuitem", { name: "Add SOL" })
      const sheet = page.getByRole("dialog", { name: "Add SOL" })
      const close = sheet.getByRole("button", { name: "Close" })
      const connection = sheet.getByRole("link", { name: "Check connection in Profile" })
      const checkBalance = sheet.getByRole("button", { name: "Check balance" })
      const expectDeposit = async (back: "Back to page" | "Back to draw") => {
        await expect(sheet).toContainText("The network selected in your wallet is unconfirmed.")
        await expect(connection).toBeVisible()
        await expect(sheet.locator("code, details, canvas, input, a[href^='solana:']")).toHaveCount(
          0,
        )
        await expect(sheet.getByRole("button", { name: "Copy address" })).toHaveCount(0)
        await expect(sheet.getByRole("button", { name: back, exact: true })).toBeVisible()
      }

      await trigger.tap()
      await expect(menu.locator("#account-balance")).toHaveText("0.0000 SOL")
      await add.tap()
      await expectDeposit("Back to page")
      await expect(close).toBeFocused()
      await expect.soft(close).toHaveCSS("outline-style", "none", { timeout: 1_000 })
      await close.tap()
      await expect(sheet).toBeHidden()
      await expect(trigger).toBeFocused({ timeout: 2_000 })

      await trigger.press("Enter")
      await expect(menu.getByRole("menuitem", { name: "Copy address" })).toBeFocused()
      await page.keyboard.press("ArrowDown")
      await expect(add).toBeFocused()
      await page.keyboard.press("Enter")
      await expect(close).toBeFocused()
      await expect(close).toHaveCSS("outline-style", "solid")
      await expect(close).toHaveCSS("outline-width", "2px")
      await page.keyboard.press(linkTab)
      await expect(connection).toBeFocused()
      await page.keyboard.press("Tab")
      await expect(checkBalance).toBeFocused()
      await page.keyboard.press("Tab")
      const backToPage = sheet.getByRole("button", { name: "Back to page", exact: true })
      await expect(backToPage).toBeFocused()
      await expect(backToPage).toHaveCSS("outline-style", "solid")
      await page.keyboard.press("Enter")
      await expect(sheet).toBeHidden()
      await expect(add).toBeFocused()
      await page.keyboard.press("Escape")
      await expect(trigger).toBeFocused()

      const draw = page.locator("#draw-bar").getByRole("button", { name: "Draw now" })
      await page.evaluate(() => scrollTo(0, document.body.scrollHeight))
      await draw.tap()
      await expectDeposit("Back to draw")
      await expect(close).toBeFocused()
      await expect(close).toHaveCSS("outline-style", "none")
      await page.keyboard.press(linkTab)
      await expect(connection).toBeFocused()
      await page.keyboard.press("Tab")
      await expect(checkBalance).toBeFocused()
      await page.keyboard.press("Tab")
      const backToDraw = sheet.getByRole("button", { name: "Back to draw", exact: true })
      await expect(backToDraw).toBeFocused()
      await expect(backToDraw).toHaveCSS("outline-style", "solid")
      await page.keyboard.press("Enter")
      await expect(sheet).toBeHidden()
      await expect(draw).toBeFocused()
    })
  }
})
