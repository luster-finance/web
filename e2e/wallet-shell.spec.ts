import { expect, test, type Page } from "@playwright/test"
import type { WalletEventsWindow, WindowAppReadyEventAPI } from "@wallet-standard/base"

const firstWallet = "11111111111111111111111111111111"
const secondWallet = "SysvarRent111111111111111111111111111111111"
const clip = (address: string) => address.slice(0, 4) + "…" + address.slice(-4)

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
  const menu = page.locator("#menu-toggle")
  if ((await menu.isVisible()) && (await menu.getAttribute("aria-expanded")) !== "true")
    await menu.click()
  await page.locator(`#main-navigation a[data-locale-path="${to}"]`).click()
}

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
  await expect(account).toContainText(clip(firstWallet))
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
    await expect(account).toContainText(clip(firstWallet))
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
  const menu = page.locator("#menu-toggle")
  if (await menu.isVisible()) await menu.click()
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
    await expect(account).toContainText(clip(firstWallet))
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
    await page.evaluate(() => sessionStorage.removeItem("shell-test-chain"))
    const secondOwner = page.waitForRequest(
      (request) => new URL(request.url()).searchParams.get("owner") === secondWallet,
    )
    await signIn.click()
    await secondOwner
    await expect(account).toContainText(clip(secondWallet))
    await expect(page.locator("#p-coins")).toContainText("No coins yet")
  } finally {
    pendingOwner.resolve()
  }
})
