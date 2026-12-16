import { expect, test, type Page } from "@playwright/test"
import type { WalletEventsWindow, WindowAppReadyEventAPI } from "@wallet-standard/base"

const firstWallet = "11111111111111111111111111111111"
const secondWallet = "SysvarRent111111111111111111111111111111111"
const clip = (address: string, mobile: boolean) => {
  const chars = mobile ? 3 : 4
  return address.slice(0, chars) + "…" + address.slice(-chars)
}

async function useTestWallet(page: Page) {
  await page.addInitScript((first) => {
    sessionStorage.setItem("shell-test-wallet", first)
    const wallet = {
      version: "1.0.0",
      name: "Read-only test wallet",
      icon: "data:image/svg+xml,<svg/>",
      chains: ["solana:devnet"],
      accounts: [],
      features: {
        "standard:connect": {
          version: "1.0.0",
          connect: async () => {
            const chain = sessionStorage.getItem("shell-test-chain") ?? "solana:devnet"
            sessionStorage.setItem("shell-test-connected", chain)
            return {
              accounts: [{ address: sessionStorage.getItem("shell-test-wallet"), chains: [chain] }],
            }
          },
        },
        "solana:signTransaction": {
          version: "1.0.0",
          signTransaction: () => {
            throw new Error("Read-only wallet")
          },
        },
      },
    }
    const register = (api: WindowAppReadyEventAPI) =>
      api.register(wallet as unknown as Parameters<typeof api.register>[0])
    ;(window as unknown as WalletEventsWindow).addEventListener(
      "wallet-standard:app-ready",
      (event) => register(event.detail),
    )
    window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: register }))
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (text: string) => {
          sessionStorage.setItem("shell-test-copy", text)
        },
      },
    })
  }, firstWallet)
}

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
  isMobile,
}) => {
  await useTestWallet(page)
  await page.route("https://api.devnet.solana.com/**", (route) =>
    route.fulfill({ json: { result: { value: 42000000 } } }),
  )
  await page.goto("/?lang=ja&signer=injected")
  await page.locator(".account .sign-in").click()
  const account = page.locator(".account-trigger")
  await expect(account).toContainText(clip(firstWallet, isMobile))
  const initial = await page.evaluate(() => {
    const header = document.querySelector(".site-header") as HTMLElement
    const address = header.querySelector(".account-trigger") as HTMLElement
    header.dataset.identity = "header"
    address.dataset.identity = "address"
    return performance.timeOrigin
  })
  const assertShell = async () => {
    await expect(page.locator(".site-header")).toHaveAttribute("data-identity", "header")
    await expect(account).toHaveAttribute("data-identity", "address")
    await expect(account).toContainText(clip(firstWallet, isMobile))
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(initial)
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

test("menu reads on demand and old account replies cannot outlive sign-out", async ({
  page,
  isMobile,
}) => {
  await useTestWallet(page)
  const pendingOwner = Promise.withResolvers<void>()
  let slowOwners = 0
  let reads = 0
  await page.route("https://api.devnet.solana.com/**", async (route) => {
    reads++
    await route.fulfill({ json: { result: { value: 42000000 } } })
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
    await expect(account).toContainText(clip(firstWallet, isMobile))
    expect(reads).toBe(0)
    await account.click()
    const menu = page.getByRole("menu", { name: /Account menu/ })
    const copy = menu.getByRole("menuitem", { name: "Copy address" })
    await expect(copy).toBeFocused()
    await page.keyboard.press("ArrowDown")
    await expect(menu.getByRole("menuitem", { name: /Balance/ })).toBeFocused()
    await expect(menu.getByText("0.0420 SOL")).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(menu).toBeHidden()
    await expect(account).toBeFocused()
    await account.click()
    await copy.click()
    await expect(account.locator(".copy-check")).toBeVisible()
    expect(await page.evaluate(() => sessionStorage.getItem("shell-test-copy"))).toBe(firstWallet)
    await expect(menu).toBeHidden()
    await account.click()
    await menu.getByRole("menuitem", { name: "Add SOL" }).click()
    const deposit = page.getByRole("dialog", { name: "Add SOL" })
    await expect(deposit).toBeVisible()
    await deposit.getByRole("button", { name: "Close" }).click()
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
    const signInFailure = page.locator(".operation-toast")
    await expect(signInFailure.getByRole("alert")).toHaveText("Couldn’t sign in.")
    await page.evaluate(() => sessionStorage.removeItem("shell-test-chain"))
    const secondOwner = page.waitForRequest(
      (request) => new URL(request.url()).searchParams.get("owner") === secondWallet,
    )
    await signInFailure.getByRole("button", { name: "Retry" }).click()
    await secondOwner
    await expect(account).toContainText(clip(secondWallet, isMobile))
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
  await signIn.click()
  await expect(page.locator("#p-coins")).toContainText(coins[firstWallet])
  await navigate(page, "/market")
  await navigate(page, "/profile")
  await expect(page.locator("#p-coins")).toContainText(coins[firstWallet])

  await navigate(page, "/market")
  await expect(page).toHaveURL(/\/market\?/)
  await page.locator(".account-trigger").click()
  await page.getByRole("menuitem", { name: "Sign out" }).click()
  await expect(signIn).toBeVisible()
  await shown()
  await navigate(page, "/profile")
  await expect(page.locator("#p-wallet")).toContainText("Not signed in")
  expect(await shown()).toEqual([])

  await navigate(page, "/market")
  await page.evaluate((next) => sessionStorage.setItem("shell-test-wallet", next), secondWallet)
  await signIn.click()
  await expect(page.locator(".account-trigger")).toBeVisible()
  await navigate(page, "/profile")
  await expect(page.locator("#p-wallet")).toContainText(secondWallet.slice(0, 4))
  second.resolve()
  await expect(page.locator("#p-coins")).toContainText(coins[secondWallet])
  expect(await shown()).not.toContain(coins[firstWallet])
})

test("history restores the chosen locale, canonical URL and internal links", async ({ page }) => {
  await page.goto("/?lang=en")
  const documentStart = await page.evaluate(() => performance.timeOrigin)
  await navigate(page, "/market")
  await page.locator(".market-catalog a.prize").first().click()
  await expect(page).toHaveURL(/\/coins\/\d+\?lang=en$/)
  const coinPath = new URL(page.url()).pathname
  const mobile = page.locator("#menu-toggle")
  if (await mobile.isVisible()) await mobile.click()
  await page.locator(".pref-trigger").click()
  await page.getByRole("menuitemradio", { name: "日本語" }).click()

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
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(documentStart)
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
  await expect(page.locator("#m-price s")).toHaveText("￥500")
})

test("the mobile sheet shows an initial focus ring for keyboard users", async ({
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
  const menuToggle = page.locator("#menu-toggle")
  const nav = page.locator("#main-navigation")
  const headerMenu = page.locator("#header-menu")
  await menuToggle.tap()
  await expect(nav.getByRole("link")).toHaveCount(3)
  await expect(headerMenu.getByRole("link")).toHaveCount(0)
  const logout = headerMenu.getByRole("button", { name: "Sign out" })
  const textLeft = (node: Element) => {
    const range = document.createRange()
    range.selectNodeContents(node)
    return range.getBoundingClientRect().left
  }
  expect(await headerMenu.locator(".hamburger-account > .data").evaluate(textLeft)).toBe(16)
  expect(await logout.evaluate(textLeft)).toBe(16)
  await menuToggle.tap()

  const sheet = page.getByRole("dialog", { name: /Account menu/ })
  const copy = sheet.getByRole("menuitem", { name: "Copy address" })
  await trigger.tap()
  await expect(copy).toBeFocused()
  await expect(copy).toHaveCSS("outline-style", "none")
  await sheet.getByRole("button", { name: "Close" }).tap()
  await expect(sheet).toBeHidden()
  await expect(trigger).toBeFocused()

  await trigger.press("Enter")
  await expect(copy).toBeFocused()
  await expect(copy).toHaveCSS("outline-style", "solid")
  await page.keyboard.press("Escape")
  await expect(sheet).toBeHidden()
  await expect(trigger).toBeFocused()
  await expect(trigger).toHaveCSS("outline-style", "solid")
})

test.describe("Add SOL on a touch viewport", () => {
  test.use({ hasTouch: true })

  for (const width of [390, 360]) {
    test(`Add SOL tracks input and restores focus at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 })
      await useTestWallet(page)
      await page.route("https://api.devnet.solana.com/**", (route) =>
        route.fulfill({ json: { result: { value: 0 } } }),
      )
      await page.goto("/?lang=en&signer=injected")
      await page.locator(".account .sign-in").tap()
      const trigger = page.getByRole("button", { name: /Account menu/ })
      const menu = page.getByRole("menu", { name: /Account menu/ })
      const add = menu.getByRole("menuitem", { name: "Add SOL" })
      const sheet = page.getByRole("dialog", { name: "Add SOL" })
      const close = sheet.getByRole("button", { name: "Close" })

      await trigger.tap()
      await expect(menu.getByRole("menuitem", { name: /Balance/ })).toContainText("0.0000 SOL")
      await add.tap()
      await expect(close).toBeFocused()
      await expect.soft(close).toHaveCSS("outline-style", "none", { timeout: 1_000 })
      await close.tap()
      await expect(sheet).toBeHidden()
      await expect(trigger).toBeFocused({ timeout: 2_000 })

      await trigger.press("Enter")
      await expect(menu.getByRole("menuitem", { name: "Copy address" })).toBeFocused()
      await page.keyboard.press("ArrowDown")
      await page.keyboard.press("ArrowDown")
      await expect(add).toBeFocused()
      await page.keyboard.press("Enter")
      await expect(close).toBeFocused()
      await expect(close).toHaveCSS("outline-style", "solid")
      await expect(close).toHaveCSS("outline-width", "2px")
      await page.keyboard.press("Tab")
      const copy = sheet.getByRole("button", { name: "Copy address" })
      await expect(copy).toBeFocused()
      await expect(copy).toHaveCSS("outline-style", "solid")
      await page.keyboard.press("Escape")
      await expect(sheet).toBeHidden()
      await expect(trigger).toBeFocused()

      const draw = page.locator("#draw-bar").getByRole("button", { name: "Draw now" })
      await page.evaluate(() => scrollTo(0, document.body.scrollHeight))
      await draw.tap()
      await expect(close).toBeFocused()
      await expect(close).toHaveCSS("outline-style", "none")
      await page.keyboard.press("Tab")
      await expect(copy).toBeFocused()
      await expect(copy).toHaveCSS("outline-style", "solid")
      await page.keyboard.press("Escape")
      await expect(sheet).toBeHidden()
      await expect(draw).toBeFocused()
    })
  }
})
