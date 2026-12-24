import { expect, test, type Page } from "@playwright/test"
import { PublicKey } from "@solana/web3.js"
import type { WalletEventsWindow, WindowAppReadyEventAPI, Wallet } from "@wallet-standard/base"

import { clusters } from "../src/clusters"
import { purchaseRecord } from "../src/gacha/purchase-record"
import { short } from "../src/ui"
import { testChain } from "../tests/purchase-fixture"
import { price, serve } from "./draw-chain"
import type { FixtureWallet } from "./fixtures/wallet-reload/auth"

test.skip(!process.env.WALLET_RELOAD_E2E, "Needs the Worker built with --mode wallet-reload")

const profile = (page: Page) => page.locator("#p-wallet")
const balance = (page: Page) => profile(page).locator(".wallet-balance")
const account = (page: Page) => page.getByRole("button", { name: "Account", exact: true })
const draw = (page: Page) => page.locator("#m-action > button")
const toast = (page: Page) => page.locator(".operation-toast")

const buyer = new PublicKey(new Uint8Array(32).fill(7))
const other = new PublicKey(new Uint8Array(32).fill(8))
const wrong = new PublicKey(new Uint8Array(32).fill(9))
const address = buyer.toBase58()
const linked = (key: PublicKey, second = 20, client = "reload_test_wallet"): FixtureWallet => ({
  type: "wallet",
  chainType: "solana",
  walletClientType: client,
  address: key.toBase58(),
  latestVerifiedAt: new Date(Date.UTC(2026, 9, 1, 0, 0, second)).toISOString(),
})

async function setup(page: Page, wallets = [linked(buyer)], email?: string) {
  const { control } = await serve(page, testChain({ buyer }), { injectSigner: false })
  await page.route("**/api/v3/inventory?*", (route) => {
    const owner = new URL(route.request().url()).searchParams.get("owner")
    const items = owner === address ? [{ serial: 1, id: address, minted: true, owner }] : []
    return route.fulfill({
      json: {
        index: { indexedAt: 1, pool: { seeded: 100, pending: 0, availableSerials: [2] } },
        total: items.length,
        pages: 1,
        items,
      },
    })
  })
  await page.route("**/api/v3/events?*", (route) => route.fulfill({ json: { items: [] } }))
  const requests = { connects: 0, signatures: 0 }
  await page.exposeFunction("countWalletConnection", () => ++requests.connects)
  await page.exposeFunction("countWalletSignature", () => ++requests.signatures)
  await page.addInitScript(
    ({ wallets, email, choices }) => {
      if (window !== window.top) return
      sessionStorage.setItem("wallet-reload-test", JSON.stringify({ linked: wallets, email }))
      const browser = window as unknown as WalletEventsWindow & {
        countWalletConnection(): Promise<number>
        countWalletSignature(): Promise<number>
      }
      const chains = ["solana:devnet"] as const
      const initial = choices.map(({ address, bytes }) => ({
        address,
        publicKey: new Uint8Array(bytes),
        chains,
        features: ["solana:signTransaction"] as const,
      }))
      let connected: typeof initial = []
      const listeners = new Set<(input: { accounts: typeof initial }) => void>()
      const wallet = {
        name: "Reload test wallet",
        version: "1.0.0",
        icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=",
        chains,
        get accounts() {
          return connected
        },
        features: {
          "standard:connect": {
            version: "1.0.0",
            async connect() {
              await browser.countWalletConnection()
              const mode = sessionStorage.getItem("wallet-connect-mode")
              if (mode === "silent") return new Promise(() => {})
              if (mode === "locked") throw new Error("The wallet is locked")
              if (mode === "cancel") throw new Error("User rejected the request.")
              connected = [initial[mode === "wrong" ? 1 : 0]!]
              listeners.forEach((handler) => handler({ accounts: connected }))
              return { accounts: connected }
            },
          },
          "standard:events": {
            version: "1.0.0",
            on(_: string, handler: (input: { accounts: typeof initial }) => void) {
              listeners.add(handler)
              return () => listeners.delete(handler)
            },
          },
          "solana:signTransaction": {
            version: "1.0.0",
            async signTransaction() {
              await browser.countWalletSignature()
              return new Promise(() => {})
            },
          },
        },
      } satisfies Wallet
      const register = (api: WindowAppReadyEventAPI) => api.register(wallet)
      browser.addEventListener("wallet-standard:app-ready", (event) => register(event.detail))
      window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: register }))
    },
    {
      wallets,
      email,
      choices: [buyer, wrong].map((key) => ({
        address: key.toBase58(),
        bytes: [...key.toBytes()],
      })),
    },
  )
  return { control, requests }
}

async function signIn(page: Page) {
  await page.goto("/profile?lang=en", { waitUntil: "domcontentloaded" })
  await profile(page).getByRole("button", { name: "Sign in", exact: true }).click()
  await expect(account(page)).toBeVisible()
}

test("Profile, Market and Gacha restore without a wallet prompt, then one press connects and asks for a signature", async ({
  page,
}) => {
  const { control, requests } = await setup(page)
  await signIn(page)
  await expect(balance(page)).toHaveText("1.0000 SOL")
  await page.reload()
  await expect(balance(page)).toHaveText("1.0000 SOL")
  await expect(page.locator("#p-coins button.prize")).toHaveCount(1)
  await expect(profile(page).getByRole("link", { name: short(address) })).toBeVisible()
  await expect(profile(page).getByRole("button", { name: "Reconnect wallet" })).toHaveCount(0)

  await page.goto("/?lang=en")
  await page.reload()
  await expect(account(page)).toBeVisible()
  await expect(draw(page)).toHaveText("Draw now")
  await page.goto("/market?lang=en")
  await page.reload()
  await expect(account(page)).toBeVisible()
  expect(requests).toEqual({ connects: 1, signatures: 0 })
  expect(control.asked.quote).toBeUndefined()
  await page.getByRole("link", { name: "Draw now", exact: true }).first().click()
  await expect(page).toHaveURL(/\/?\?lang=en(?:#m-action)?$/)
  await expect(draw(page)).toHaveText("Confirm in your wallet…")
  await expect.poll(() => requests.signatures).toBe(1)
  expect(requests.connects).toBe(2)
  expect(control.asked.quote).toBe(1)
  expect(control.asked.sendTransaction).toBeUndefined()
})

test("an unfunded address opens Add SOL before opening the wallet", async ({ page }) => {
  const { control, requests } = await setup(page)
  await signIn(page)
  control.balance = 0
  await page.goto("/?lang=en")
  await draw(page).click()
  await expect(page.getByRole("dialog", { name: "Add SOL", exact: true })).toBeVisible()
  expect(requests).toEqual({ connects: 1, signatures: 0 })
  expect(control.asked.quote).toBeUndefined()
})

for (const mode of ["locked", "silent", "wrong", "cancel"] as const) {
  test(`a ${mode} wallet never requests a quote, and the next press can recover`, async ({
    page,
  }) => {
    const { control, requests } = await setup(page)
    await signIn(page)
    await page.goto("/?lang=en")
    await page.evaluate((mode) => sessionStorage.setItem("wallet-connect-mode", mode), mode)
    await draw(page).click()
    await expect(draw(page)).toHaveText("Draw now", { timeout: 18_000 })
    if (mode === "cancel") {
      await expect(page.locator("#m-action [role=status]")).toContainText(
        "Wallet not connected. Nothing was sent.",
      )
      await expect(toast(page)).toHaveCount(0)
    } else {
      await expect(toast(page)).toContainText(
        mode === "wrong" ? "A different wallet is connected." : "Couldn’t connect your wallet.",
      )
      await expect(toast(page)).toContainText(
        mode === "wrong"
          ? `Switch to ${short(address)} in your wallet, then try again.`
          : "You weren’t charged for the draw.",
      )
    }
    expect(control.asked.quote).toBeUndefined()
    expect(control.asked.sendTransaction).toBeUndefined()
    expect(requests).toEqual({ connects: 2, signatures: 0 })
    await page.evaluate(() => sessionStorage.removeItem("wallet-connect-mode"))
    if (mode === "cancel") await draw(page).click()
    else await toast(page).getByRole("button", { name: "Retry" }).click()
    await expect.poll(() => requests.signatures).toBe(1)
    expect(control.asked.quote).toBe(1)
    expect(control.asked.sendTransaction).toBeUndefined()
  })
}

test("a remembered choice wins over a newer linked account after reload", async ({ page }) => {
  const { requests } = await setup(page, [linked(other, 10), linked(buyer)])
  await signIn(page)
  await expect(profile(page).getByRole("link", { name: short(address) })).toBeVisible()
  await page.evaluate(() => {
    const key = "privy:wallet-reload-fixture"
    const user = JSON.parse(localStorage.getItem(key)!)
    user.linked[0].latestVerifiedAt = new Date().toISOString()
    localStorage.setItem(key, JSON.stringify(user))
  })
  await page.reload()
  await expect(profile(page).getByRole("link", { name: short(address) })).toBeVisible()
  expect(requests.connects).toBe(1)
})

test("a tie requires a linked choice and then restores that account on reload", async ({
  page,
}) => {
  const { requests } = await setup(page, [linked(other), linked(buyer)])
  await signIn(page)
  await expect(profile(page)).toContainText("Wallet not connected")
  await expect(balance(page)).toHaveCount(0)
  const reconnect = profile(page).getByRole("button", { name: "Reconnect wallet" })
  await page.evaluate(() => sessionStorage.setItem("wallet-connect-mode", "wrong"))
  await reconnect.click()
  await expect(profile(page).getByRole("button", { name: "Reconnecting…" })).toBeDisabled()
  await page.getByRole("button", { name: "Connect test wallet" }).click()
  await expect(toast(page)).toContainText("A different wallet is connected.")
  await expect(toast(page)).toContainText(
    "Switch to the wallet you signed in with, then try again.",
  )
  await expect(balance(page)).toHaveCount(0)
  await page.evaluate(() => sessionStorage.removeItem("wallet-connect-mode"))
  await toast(page).getByRole("button", { name: "Retry" }).click()
  await page.getByRole("button", { name: "Connect test wallet" }).click()
  await expect(balance(page)).toHaveText("1.0000 SOL")
  await expect(profile(page).getByRole("button", { name: "Add SOL" })).toBeFocused()
  await page.reload()
  await expect(profile(page).getByRole("link", { name: short(address) })).toBeVisible()
  expect(requests.connects).toBe(3)
})

test("an email account shows creation until it has a wallet, then keeps its balance on reload", async ({
  page,
}) => {
  const { requests } = await setup(page, [], "buyer@example.test")
  await signIn(page)
  await expect(profile(page)).toContainText("Creating your wallet…")
  await page.evaluate(
    (wallet) => {
      localStorage.setItem(
        "privy:wallet-reload-fixture",
        JSON.stringify({
          email: "buyer@example.test",
          linked: [wallet],
        }),
      )
    },
    linked(buyer, 20, "privy"),
  )
  await page.reload()
  await expect(balance(page)).toHaveText("1.0000 SOL")
  await expect(profile(page)).not.toContainText("Creating your wallet…")
  expect(requests.connects).toBe(0)
})

test("an open purchase resumes after reload without asking the wallet or taking another quote", async ({
  page,
}) => {
  const { control, requests } = await setup(page)
  await signIn(page)
  const record = purchaseRecord(
    { getItem: () => null, setItem() {} },
    {
      program: clusters.devnet.programId,
      buyer: address,
    },
  )
  await page.goto("/?lang=en")
  await page.evaluate(
    ([key, data]) => localStorage.setItem(key!, data!),
    [
      record.key,
      JSON.stringify({
        open: {
          requestId: "1".repeat(32),
          ticket: other.toBase58(),
          paid: price,
          signature: "3".repeat(88),
          lastValidBlockHeight: 999_999,
        },
      }),
    ],
  )
  await page.reload()
  await expect(draw(page)).toHaveText("Checking purchase…")
  await expect.poll(() => control.asked.getSignatureStatuses).toBeGreaterThan(0)
  expect(requests).toEqual({ connects: 1, signatures: 0 })
  expect(control.asked.quote).toBeUndefined()
  expect(control.asked.sendTransaction).toBeUndefined()
})
