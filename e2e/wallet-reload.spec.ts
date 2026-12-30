import { readFileSync } from "node:fs"

import { expect, type Locator, type Page } from "@playwright/test"
import { PublicKey } from "@solana/web3.js"
import type { WalletEventsWindow, WindowAppReadyEventAPI, Wallet } from "@wallet-standard/base"

import { clusters } from "../src/clusters"
import { drawAccountKey, drawIntentKey, tabAccountKey } from "../src/edition/draw-intent"
import { purchaseRecord } from "../src/gacha/purchase-record"
import { short } from "../src/ui"
import { testChain } from "../tests/purchase-fixture"
import { price, serve } from "./draw-chain"
import type { FixtureWallet } from "./fixtures/wallet-reload/auth"
import { openLanguageMenu } from "./site-menu"
import { test } from "./test"

test.skip(!process.env.WALLET_RELOAD_E2E, "Needs the Worker built with --mode wallet-reload")

const profile = (page: Page) => page.locator("#p-wallet")
const balance = (page: Page) => profile(page).locator(".wallet-balance")
const account = (page: Page) => page.getByRole("button", { name: "Account", exact: true })
const action = (page: Page) => page.locator("#m-action")
const draw = (page: Page) => page.locator("#m-action > button")
const toast = (page: Page) => page.locator(".operation-toast")
const connect = (page: Page) => page.getByRole("button", { name: "Connect test wallet" })
const spoken = (page: Page) => page.locator("#m-action [role=status]")
const close = (page: Page) => page.getByRole("button", { name: "Close test wallet" })
const reconnect = (page: Page) => profile(page).getByRole("button", { name: "Reconnect wallet" })
const remembered = (page: Page) =>
  page.evaluate(() => localStorage.getItem("luster-wallet-selection:wallet-reload-user"))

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

async function setup(
  page: Page,
  wallets = [linked(buyer)],
  email?: string,
  buyerChain: "solana:devnet" | "solana:mainnet" = "solana:devnet",
  quoteBuyer = buyer,
) {
  const { chain, control } = await serve(page, testChain({ buyer: quoteBuyer }), {
    injectSigner: false,
  })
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
    ({ wallets, email, choices, buyerChain }) => {
      if (window !== window.top) return
      sessionStorage.setItem("wallet-reload-test", JSON.stringify({ linked: wallets, email }))
      const browser = window as unknown as WalletEventsWindow & {
        countWalletConnection(): Promise<number>
        countWalletSignature(): Promise<number>
      }
      const initial = choices.map(({ address, bytes }, index) => ({
        address,
        publicKey: new Uint8Array(bytes),
        chains: [index === 0 ? buyerChain : "solana:devnet"] as const,
        features: ["solana:signTransaction"] as const,
      }))
      const embedded = wallets.find((wallet) => wallet.walletClientType === "privy")
      let connected = initial.filter((account) => account.address === embedded?.address)
      const listeners = new Set<(input: { accounts: typeof initial }) => void>()
      const standard = {
        "standard:connect": {
          version: "1.0.0",
          async connect() {
            await browser.countWalletConnection()
            const mode = sessionStorage.getItem("wallet-connect-mode")
            if (mode === "late")
              await new Promise<void>((resolve) =>
                window.addEventListener("wallet-test-approve", () => resolve(), { once: true }),
              )
            if (mode === "locked") throw new Error("The wallet is locked")
            if (mode === "cancel") throw new Error("User rejected the request.")
            const selected = mode === "other" ? initial[2]! : initial[mode === "wrong" ? 1 : 0]!
            const accounts = mode === "many" ? [initial[1]!, initial[0]!] : [selected]
            if (mode !== "no-signer") {
              connected = accounts
              document.documentElement.dataset.walletTestConnected = accounts[0]!.address
              listeners.forEach((handler) => handler({ accounts }))
            }
            return { accounts }
          },
        },
        "standard:events": {
          version: "1.0.0",
          on(_: string, handler: (input: { accounts: typeof initial }) => void) {
            listeners.add(handler)
            return () => listeners.delete(handler)
          },
        },
      }
      const signing = {
        version: "1.0.0",
        async signTransaction() {
          await browser.countWalletSignature()
          const refuse = sessionStorage.getItem("wallet-test-refuse-signature")
          if (!refuse) return new Promise(() => {})
          if (refuse === "late")
            await new Promise<void>((resolve) =>
              window.addEventListener("wallet-test-refuse", () => resolve(), { once: true }),
            )
          document.documentElement.dataset.walletTestRefused = "true"
          throw new Error("User rejected the request.")
        },
      }
      const wallet = {
        name: "Reload test wallet",
        version: "1.0.0",
        icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=",
        chains:
          buyerChain === "solana:mainnet" ? ["solana:devnet", "solana:mainnet"] : ["solana:devnet"],
        get accounts() {
          return connected
        },
        get features() {
          return sessionStorage.getItem("wallet-test-no-sign") === "true"
            ? standard
            : { ...standard, "solana:signTransaction": signing }
        },
      } satisfies Wallet
      const register = (api: WindowAppReadyEventAPI) => {
        if (sessionStorage.getItem("wallet-test-sui") === "true")
          api.register({
            ...wallet,
            chains: ["sui:mainnet"],
            accounts: [],
            features: {
              ...wallet.features,
              "standard:connect": {
                async connect() {
                  return { accounts: [initial[1]!] }
                },
              },
            },
          })
        api.register(wallet)
      }
      browser.addEventListener("wallet-standard:app-ready", (event) => register(event.detail))
      window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: register }))
    },
    {
      wallets,
      email,
      buyerChain,
      choices: [buyer, wrong, other].map((key) => ({
        address: key.toBase58(),
        bytes: [...key.toBytes()],
      })),
    },
  )
  return { chain, control, requests }
}

type Site = Awaited<ReturnType<typeof setup>>

async function signIn(page: Page) {
  await page.goto("/profile?lang=en", { waitUntil: "domcontentloaded" })
  await profile(page).getByRole("button", { name: "Sign in", exact: true }).click()
  await expect(account(page)).toBeVisible()
}

async function recordClipboard(page: Page) {
  const written: string[] = []
  await page.exposeFunction("recordTradingCopy", (value: string) => written.push(value))
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: Reflect.get(window, "recordTradingCopy") },
    })
  })
  return written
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
  await expect(reconnect(page)).toBeEnabled()

  await page.goto("/?lang=en")
  await page.reload()
  await expect(account(page)).toBeVisible()
  await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
  await expect(draw(page)).toHaveText("Draw now")
  await page.goto("/market?lang=en")
  await page.reload()
  await expect(account(page)).toBeVisible()
  expect(requests).toEqual({ connects: 1, signatures: 0 })
  expect(control.asked.quote).toBeUndefined()
  await page.getByRole("link", { name: "Draw now", exact: true }).first().click()
  await expect(page).toHaveURL(/\/\?lang=en$/)
  await expect(action(page)).toHaveAttribute("data-purchase-step", "wallet")
  await expect(draw(page)).toHaveText("Draw now")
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

const drawPosition = (page: Page) =>
  page.evaluate(() => {
    const coin = Array.from(document.querySelectorAll<HTMLElement>(".pool .prize")).find(
      (item) =>
        item.getBoundingClientRect().top >= 80 &&
        item.getBoundingClientRect().bottom <= innerHeight,
    )
    return {
      scrollY,
      coin: coin?.textContent,
      top: coin?.getBoundingClientRect().top,
    }
  })

async function expectExternalDeposit(
  sheet: Locator,
  back: "Back to draw" | "Back to page",
  connected = true,
) {
  await expect(sheet.locator(".deposit-chain")).toContainText("Target network")
  await expect(sheet.locator(".deposit-chain")).toContainText("Solana Devnet")
  await expect(sheet).toContainText("The network selected in your wallet is unconfirmed.")
  await expect(sheet.getByRole("link", { name: "Check connection in Profile" })).toBeVisible()
  await expect(sheet.locator("code, details, canvas, input, a[href^='solana:']")).toHaveCount(0)
  await expect(sheet.getByRole("button", { name: "Copy address" })).toHaveCount(0)
  await expect(sheet.locator(".deposit-balance")).toHaveCount(connected ? 1 : 0)
  await expect(sheet.getByRole("button", { name: back, exact: true })).toBeVisible()
}

const connectedAccounts = (page: Page) =>
  page.evaluate(() => {
    const accounts: { address: string; chains: readonly string[] }[] = []
    const api: WindowAppReadyEventAPI = {
      register(...wallets) {
        for (const wallet of wallets)
          if (wallet.name === "Reload test wallet")
            accounts.push(...wallet.accounts.map(({ address, chains }) => ({ address, chains })))
        return () => {}
      },
    }
    window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: api }))
    return accounts
  })

for (const scenario of [
  "connected on Mainnet",
  "connected on Devnet",
  "disconnected after reload",
] as const)
  test(`external SIWS Add SOL protects the address and restores focus and list position (${scenario})`, async ({
    page,
  }, info) => {
    const disconnected = scenario === "disconnected after reload"
    // Fix Date before any balance cache captures Date.now, including on the reloaded page.
    if (disconnected) await page.clock.setFixedTime(Date.now())
    const mainnet = scenario === "connected on Mainnet"
    const { control, requests } = await setup(
      page,
      [linked(other, 10, "privy"), linked(buyer)],
      undefined,
      mainnet ? "solana:mainnet" : undefined,
    )
    const written = await recordClipboard(page)
    await signIn(page)
    await expect(profile(page).getByRole("link", { name: short(address) })).toBeVisible()
    const connected = [{ address, chains: [mainnet ? "solana:mainnet" : "solana:devnet"] }]
    await expect.poll(() => connectedAccounts(page)).toEqual(connected)
    if (disconnected) {
      await page.reload()
      await expect(profile(page).getByRole("link", { name: short(address) })).toBeVisible()
    }
    const accountsAtEntry = disconnected
      ? [{ address: other.toBase58(), chains: ["solana:devnet"] }]
      : connected
    control.balance = 0
    await page.locator("#main-navigation").getByRole("link", { name: "Gacha" }).click()
    await expect(page).toHaveURL("/?lang=en")
    await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")

    const sheet = page.getByRole("dialog", { name: "Add SOL" })
    const narrow = (page.viewportSize()?.width ?? 0) < 768
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    await page.evaluate((y) => window.scrollTo(0, y), narrow ? 900 : 240)
    const opener = narrow ? page.locator("#draw-bar button") : draw(page)
    await expect(opener).toBeInViewport()
    const before = await drawPosition(page)
    expect(before.scrollY).toBeGreaterThan(0)
    expect(before.coin).toBeTruthy()

    const add = page.getByRole("menuitem", { name: "Add SOL", exact: true })
    await account(page).press("Enter")
    await add.press("Enter")
    await expectExternalDeposit(sheet, "Back to page", !disconnected)
    const menuAccounts = await connectedAccounts(page)
    expect(menuAccounts).toEqual(accountsAtEntry)
    const menuReads = control.asked.getBalance ?? 0
    if (!disconnected) {
      await expect(sheet.locator(".deposit-balance b")).toHaveText("0.0000 SOL")
      await sheet.getByRole("button", { name: "Check balance" }).click()
      await expect.poll(() => control.asked.getBalance ?? 0).toBeGreaterThan(menuReads)
    } else await page.evaluate(() => window.dispatchEvent(new Event("focus")))
    await sheet.getByRole("button", { name: "Back to page" }).press("Enter")
    await expect(sheet).toHaveCount(0)
    if (!narrow) {
      await expect(add).toBeVisible()
      await expect(add).toBeFocused()
      await page.keyboard.press("Escape")
    }
    await expect(account(page)).toBeFocused()
    expect(await drawPosition(page)).toEqual(before)
    if (disconnected) expect(control.asked.getBalance ?? 0).toBe(menuReads)

    await opener.press("Enter")
    await expectExternalDeposit(sheet, "Back to draw", !disconnected)
    const drawAccounts = await connectedAccounts(page)
    expect(drawAccounts).toEqual(accountsAtEntry)
    const drawReads = control.asked.getBalance ?? 0
    if (!disconnected) {
      await sheet.getByRole("button", { name: "Check balance" }).click()
      await expect.poll(() => control.asked.getBalance ?? 0).toBeGreaterThan(drawReads)
    } else await page.evaluate(() => window.dispatchEvent(new Event("focus")))
    await sheet.getByRole("button", { name: "Back to draw" }).press("Enter")
    await expect(sheet).toHaveCount(0)
    await expect(opener).toBeFocused()
    const returned = await drawPosition(page)
    expect(returned).toEqual(before)
    if (disconnected) expect(control.asked.getBalance ?? 0).toBe(drawReads)
    await info.attach("external-add-sol", {
      body: JSON.stringify({ menuAccounts, drawAccounts, before, returned }),
      contentType: "application/json",
    })
    expect(written).toEqual([])
    expect(requests).toEqual({ connects: 1, signatures: 0 })
    expect(control.asked.quote).toBeUndefined()
    expect(control.asked.getLatestBlockhash).toBeUndefined()
    expect(control.asked.sendTransaction).toBeUndefined()

    control.balance = 1_000_000_000
    await opener.press("Enter")
    await expect.poll(() => requests.signatures).toBe(1)
    expect(control.asked.quote).toBe(1)
    expect(control.asked.sendTransaction).toBeUndefined()
  })

test("Back to draw restores keyboard focus while a stylesheet is loading", async ({ page }) => {
  const { control } = await setup(
    page,
    [linked(other, 10, "privy"), linked(buyer)],
    undefined,
    "solana:mainnet",
  )
  await signIn(page)
  control.balance = 0
  await page.locator("#main-navigation").getByRole("link", { name: "Gacha" }).click()
  await expect(page).toHaveURL("/?lang=en")
  await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")

  const requested = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await page.route("**/held-draw-focus.css", async (route) => {
    requested.resolve()
    await release.promise
    await route.fulfill({ contentType: "text/css", body: "" })
  })
  const opener = draw(page)
  const sheet = page.getByRole("dialog", { name: "Add SOL" })
  try {
    // A late stylesheet can still be pending when the modal leaves the top layer.
    await page.evaluate(() => {
      const stylesheet = document.createElement("link")
      stylesheet.rel = "stylesheet"
      stylesheet.href = "/held-draw-focus.css"
      document.head.append(stylesheet)
    })
    await requested.promise
    await opener.press("Enter")
    await expectExternalDeposit(sheet, "Back to draw")
    await page.evaluate(() => window.dispatchEvent(new Event("focus")))
    await sheet.getByRole("button", { name: "Back to draw" }).press("Enter")
    await expect(sheet).toHaveCount(0)
    await expect(opener).toBeFocused()
  } finally {
    release.resolve()
  }
})

test("closing desktop Add SOL without an exit transition keeps the keyboard return row until an outside click", async ({
  page,
}) => {
  test.skip((page.viewportSize()?.width ?? 0) < 768, "Desktop Account menu")
  await setup(page)
  await signIn(page)
  await page.addStyleTag({
    content: "dialog.sheet, dialog.sheet::backdrop { transition: none !important }",
  })
  const sheet = page.getByRole("dialog", { name: "Add SOL", exact: true })
  const add = page.getByRole("menuitem", { name: "Add SOL", exact: true })
  await account(page).press("Enter")
  await add.press("Enter")
  await expectExternalDeposit(sheet, "Back to page")
  await sheet.getByRole("button", { name: "Back to page" }).press("Enter")
  await expect(sheet).toHaveCount(0)
  await expect(add).toBeVisible({ timeout: 3_000 })
  await expect(add).toBeFocused()

  await page.getByRole("heading", { level: 1 }).click()
  await expect(account(page)).toHaveAttribute("aria-expanded", "false")
  await expect(add).toBeHidden()
})

async function holdPageScripts(page: Page) {
  const scripts = Promise.withResolvers<void>()
  await page.route("**/_next/static/chunks/*.js", async (route) => {
    await scripts.promise
    await route.fallback().catch(() => {})
  })
  return scripts.resolve
}

// A press on the Profile that the Worker rendered, before any script of the page has run.
async function pressBeforeStart(page: Page, options?: Parameters<Locator["click"]>[0]) {
  const start = await holdPageScripts(page)
  await page.goto("/profile?lang=en", { waitUntil: "commit" })
  await profile(page)
    .getByRole("link", { name: "Draw now", exact: true })
    .click({ noWaitAfter: true, ...options })
  return start
}

for (const clickCount of [1, 2])
  test(`Draw now pressed ${clickCount === 1 ? "once" : "twice"} while Profile loads asks for one signature`, async ({
    page,
  }) => {
    const { control, requests } = await setup(page)
    await signIn(page)
    const start = await pressBeforeStart(page, { clickCount })
    await expect(page).toHaveURL("/?lang=en")
    start()
    await expect.poll(() => requests.signatures).toBe(1)
    await expect(action(page)).toHaveAttribute("data-purchase-step", "wallet")
    expect(requests).toEqual({ connects: 2, signatures: 1 })
    expect(control.asked.quote).toBe(1)
    expect(control.asked.sendTransaction).toBeUndefined()
  })

/**
 * Holds the file with the shared parts of every page, so React has started but has not reached the links. The browser
 * context must not have read it before: WebKit takes a file it kept in memory without asking this route.
 */
async function holdHydration(page: Page) {
  const manifest: Record<string, { file: string; dynamicImports?: string[] }> = JSON.parse(
    readFileSync("dist/client/.vite/manifest.json", "utf8"),
  )
  const shell = Object.entries(manifest).find(
    ([name, { dynamicImports }]) =>
      name.startsWith("virtual:vinext-client-reference-group") &&
      dynamicImports?.includes("src/edition/market.ts"),
  )
  const held = Promise.withResolvers<void>()
  const released = Promise.withResolvers<void>()
  await page.route("/" + shell![1].file, async (route) => {
    held.resolve()
    await released.promise
    await route.fallback().catch(() => {})
  })
  return { held: held.promise, release: released.resolve }
}

for (const path of ["/profile", "/coins/10"])
  test(`Draw now pressed on ${path} while React hydrates it asks for one signature`, async ({
    browser,
    context,
    page: earlier,
  }) => {
    await setup(earlier)
    await signIn(earlier)
    const returning = await browser.newContext({ storageState: await context.storageState() })
    const page = await returning.newPage()
    const { control, requests } = await setup(page)
    const hydration = await holdHydration(page)
    await page.goto(path + "?lang=en", { waitUntil: "commit" })
    const link = page.locator("#content a[data-free-draw]")
    await expect(link).toBeVisible()
    await hydration.held
    await page.waitForFunction(() =>
      Object.keys(document).some((name) => name.startsWith("_reactListening")),
    )
    expect(
      await link.evaluate((node) => Object.keys(node).some((name) => name.startsWith("__react"))),
    ).toBe(false)
    await link.click({ noWaitAfter: true })
    await expect(page).toHaveURL("/?lang=en")
    hydration.release()
    await expect.poll(() => requests.signatures).toBe(1)
    await expect(action(page)).toHaveAttribute("data-purchase-step", "wallet")
    expect(requests).toEqual({ connects: 1, signatures: 1 })
    expect(control.asked.quote).toBe(1)
    expect(control.asked.sendTransaction).toBeUndefined()
    await returning.close()
  })

for (const width of [1440, 390]) {
  /** Opens Profile, which stays unfinished until `finish`, and moves the pointer onto its Draw now. */
  async function aimBeforeReady(page: Page, prepare?: (site: Site) => void) {
    await page.setViewportSize({ width, height: 844 })
    const site = await setup(page, [linked(buyer, 20, "privy")], "buyer@example.test")
    await signIn(page)
    await expect(balance(page)).toHaveText("1.0000 SOL")
    prepare?.(site)
    await page.evaluate(() => sessionStorage.setItem("wallet-test-signer-ready", "false"))
    await page.reload()
    await expect(page.locator("html")).toHaveAttribute("data-wallet-test-sdk", "pending")
    await expect(balance(page).locator(".sk")).toHaveCount(1)
    const link = profile(page).getByRole("link", { name: "Draw now", exact: true })
    await link.hover()
    const finish = async () => {
      await page.evaluate(() => {
        sessionStorage.removeItem("wallet-test-signer-ready")
        window.dispatchEvent(new Event("wallet-test-signers-changed"))
      })
      await expect(profile(page).getByRole("link", { name: short(address) })).toBeVisible()
      await expect(balance(page).locator(".sk")).toHaveCount(0)
    }
    return { ...site, link, finish }
  }

  test(`Draw now held while Profile becomes ready asks for one signature at ${width}px`, async ({
    page,
  }) => {
    const { control, requests, finish } = await aimBeforeReady(page)
    await page.mouse.down()
    await finish()
    await page.mouse.up()
    await expect(page).toHaveURL("/?lang=en")
    await expect.poll(() => requests.signatures).toBe(1)
    await expect(action(page)).toHaveAttribute("data-purchase-step", "wallet")
    await page.waitForTimeout(500)
    expect(requests).toEqual({ connects: 0, signatures: 1 })
    expect(control.asked.quote).toBe(1)
    expect(control.asked.sendTransaction).toBeUndefined()
  })

  test(`a second Draw now on the Profile that the held press is leaving asks for no second signature at ${width}px`, async ({
    page,
  }) => {
    // Gacha stays on its way, also when Profile asks for it ahead of the press, so both presses land on Profile.
    const gacha = Promise.withResolvers<void>()
    await page.route(
      (url) => url.pathname === "/" && url.searchParams.has("_rsc"),
      async (route) => {
        await gacha.promise
        await route.fallback().catch(() => {})
      },
    )
    const { control, requests, finish } = await aimBeforeReady(page)
    const pressId = () =>
      page.evaluate(() => JSON.parse(sessionStorage.getItem("luster-open-free") ?? "null")?.id)
    await page.mouse.down()
    await finish()
    await page.mouse.up()
    await expect.poll(pressId).toBeTruthy()
    const held = await pressId()
    await expect(page).toHaveURL("/profile?lang=en")
    await page.mouse.down()
    await page.mouse.up()
    await expect.poll(async () => ![undefined, held].includes(await pressId())).toBe(true)
    await expect(page).toHaveURL("/profile?lang=en")
    expect(requests.signatures).toBe(0)
    gacha.resolve()
    await expect(page).toHaveURL("/?lang=en")
    await expect.poll(() => requests.signatures).toBe(1)
    await page.waitForTimeout(500)
    await expect(action(page)).toHaveAttribute("data-purchase-step", "wallet")
    expect(requests).toEqual({ connects: 0, signatures: 1 })
    expect(control.asked.quote).toBe(1)
  })

  for (const reason of ["closed", "short of SOL"] as const)
    test(`Draw now held while Profile becomes ready opens no wallet when the draw is ${reason} at ${width}px`, async ({
      page,
    }) => {
      const { control, requests, finish } = await aimBeforeReady(page, ({ control }) => {
        if (reason === "closed") control.intake = "stopped"
        else control.balance = 0
      })
      await page.mouse.down()
      await finish()
      await page.mouse.up()
      await expect(page).toHaveURL("/?lang=en")
      await expect(page.getByRole("dialog", { name: "Add SOL", exact: true })).toHaveCount(
        reason === "short of SOL" ? 1 : 0,
      )
      await expect(draw(page)).toHaveText(reason === "closed" ? "Not open now" : "Draw now")
      await page.waitForTimeout(500)
      expect(requests).toEqual({ connects: 0, signatures: 0 })
      expect(control.asked.quote).toBeUndefined()
    })

  test(`Draw now released outside after Profile becomes ready does nothing at ${width}px`, async ({
    page,
  }) => {
    const { control, requests, finish } = await aimBeforeReady(page)
    await page.mouse.down()
    await finish()
    await page.getByRole("heading", { name: "Profile", exact: true }).hover()
    await page.mouse.up()
    await page.waitForTimeout(500)
    await expect(page).toHaveURL("/profile?lang=en")
    expect(await page.evaluate(() => sessionStorage.getItem("luster-open-free"))).toBeNull()
    expect(requests).toEqual({ connects: 0, signatures: 0 })
    expect(control.asked.quote).toBeUndefined()
  })

  test(`Profile becomes ready around the focused Draw now at ${width}px`, async ({ page }) => {
    const { link, finish } = await aimBeforeReady(page)
    const add = profile(page).getByRole("button", { name: "Add SOL", exact: true })
    await expect(add).toBeDisabled()
    await link.focus()
    await finish()
    await expect(link).toBeFocused()
    await expect(link).toHaveClass(/btn-primary/)
    await expect(balance(page)).toHaveText("1.0000 SOL")
    await expect(profile(page).getByText("Not signed in")).toHaveCount(0)
    const kept = await link.elementHandle()
    await openLanguageMenu(page)
    await page.locator("#site-menu-panel").getByRole("menuitem", { name: "日本語" }).click()
    const translated = profile(page).getByRole("link", { name: "今すぐ引く", exact: true })
    await expect(translated).toHaveAttribute("href", "/?lang=ja")
    await expect(profile(page).getByRole("button", { name: "SOL を入れる" })).toBeVisible()
    expect(await translated.evaluate((node, kept) => node === kept, kept)).toBe(true)
    await openLanguageMenu(page)
    await page.locator("#site-menu-panel").getByRole("menuitem", { name: "English" }).click()
    await expect(link).toHaveAttribute("href", "/?lang=en")
    await add.click()
    await expect(page.getByRole("dialog", { name: "Add SOL", exact: true })).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(add).toBeFocused()
    await account(page).click()
    await page.getByRole("menuitem", { name: "Sign out" }).click()
    await expect(profile(page)).toContainText("Not signed in")
    await expect(link).toHaveCount(0)
    await profile(page).getByRole("button", { name: "Sign in", exact: true }).click()
    await expect(balance(page)).toHaveText("1.0000 SOL")
    await expect(link).toHaveCount(1)
    await expect(add).toHaveCount(1)
  })
}

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test("Draw now touched while Profile becomes ready asks for one signature", async ({
    browserName,
    page,
  }) => {
    test.skip(browserName !== "chromium", "Only Chromium can hold a touch from a test")
    const { control, requests } = await setup(
      page,
      [linked(buyer, 20, "privy")],
      "buyer@example.test",
    )
    await signIn(page)
    await expect(balance(page)).toHaveText("1.0000 SOL")
    await page.evaluate(() => sessionStorage.setItem("wallet-test-signer-ready", "false"))
    await page.reload()
    await expect(page.locator("html")).toHaveAttribute("data-wallet-test-sdk", "pending")
    const link = profile(page).getByRole("link", { name: "Draw now", exact: true })
    const { x, y, width, height } = (await link.boundingBox())!
    const touch = await page.context().newCDPSession(page)
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: x + width / 2, y: y + height / 2 }],
    })
    // At once: a touch held for half a second is a long press, which opens no link.
    await page.evaluate(() => {
      sessionStorage.removeItem("wallet-test-signer-ready")
      window.dispatchEvent(new Event("wallet-test-signers-changed"))
    })
    expect(
      await profile(page)
        .getByRole("link", { name: short(address) })
        .count(),
    ).toBe(1)
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
    await expect(page).toHaveURL("/?lang=en")
    await expect.poll(() => requests.signatures).toBe(1)
    await page.waitForTimeout(500)
    expect(requests).toEqual({ connects: 0, signatures: 1 })
    expect(control.asked.quote).toBe(1)
  })
})

test.describe("on a touch screen over Gacha", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test("Draw now touched while Profile arrives asks for one signature", async ({
    browserName,
    page,
  }) => {
    test.skip(browserName !== "chromium", "Only Chromium can hold a touch from a test")
    const { control, requests } = await setup(page)
    await signIn(page)
    await expect(balance(page)).toHaveText("1.0000 SOL")
    const fetched = Promise.withResolvers<void>()
    const arrive = await holdProfile(page, fetched.resolve)
    await page.goto("/?lang=en")
    await expect(account(page)).toBeVisible()
    await expect(page.locator("#m-action .network-cost .sk")).toHaveCount(0)
    await page.locator("#main-navigation").getByRole("link", { name: "Profile" }).click()
    await fetched.promise
    const { x, y, width, height } = (await profile(page)
      .getByRole("link", { name: "Draw now", exact: true })
      .boundingBox())!
    const touch = await page.context().newCDPSession(page)
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: x + width / 2, y: y + height / 2 }],
    })
    // At once: a touch held for half a second is a long press, which opens no link.
    arrive()
    await page.locator("#content > .profile").waitFor({ state: "attached" })
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
    await expect(page).toHaveURL("/?lang=en")
    await expect.poll(() => requests.signatures).toBe(1)
    await page.waitForTimeout(500)
    expect(requests).toEqual({ connects: 2, signatures: 1 })
    expect(control.asked.quote).toBe(1)
  })
})

// A press on the screen that the Profile menu opens over Gacha, before Profile itself arrives.
async function pressOverGacha(page: Page, clickCount = 1) {
  await page.locator("#main-navigation").getByRole("link", { name: "Profile" }).click()
  await profile(page).getByRole("link", { name: "Draw now", exact: true }).click({ clickCount })
}

async function openGachaWithoutPayloads(page: Page, holdModule = false, address = "/?lang=en") {
  const gacha = Promise.withResolvers<void>()
  await page.route(
    (url) => url.searchParams.has("_rsc"),
    () => {}, // Profile stays on its way.
  )
  if (holdModule)
    await page.route("**/_next/static/chunks/*.js", async (route) => {
      const response = await route.fetch()
      const script = await response.text()
      if (script.includes("Missing #") && script.includes("m-ev") && script.includes("m-recent"))
        await gacha.promise
      await route.fulfill({ response }).catch(() => {})
    })
  // WebKit's load event waits for the held module.
  await page.goto(address, { waitUntil: "domcontentloaded" })
  return gacha.resolve
}

for (const [waiting, clickCount, address] of [
  ["nothing", 1, "/?lang=en"],
  ["nothing", 1, "/?lang=en#m-action"],
  ["nothing", 1, "/?lang=en&utm_source=x"],
  ["nothing", 1, "/?coin=12"],
  ["nothing", 1, "/?lang=en&utm_source=x#m-action"],
  ["nothing", 1, "/?coin=12#m-action"],
  ["nothing", 2, "/?lang=en"],
  ["its module", 1, "/?lang=en"],
  ["its module", 1, "/?lang=en#m-action"],
  ["its module", 1, "/?lang=en&utm_source=x"],
  ["its module", 1, "/?coin=12#m-action"],
  ["its module", 2, "/?lang=en"],
  ["the session", 1, "/?lang=en"],
] as const)
  test(`Draw now over Gacha at ${address}, which waits for ${waiting}, asks for one signature (${clickCount} press)`, async ({
    page,
  }) => {
    const embedded = waiting === "the session"
    const { control, requests } = await setup(
      page,
      [linked(buyer, 20, embedded ? "privy" : undefined)],
      embedded ? "buyer@example.test" : undefined,
    )
    await signIn(page)
    await expect(balance(page)).toHaveText("1.0000 SOL")
    if (embedded)
      await page.evaluate(() => sessionStorage.setItem("wallet-test-signer-ready", "false"))
    const start = await openGachaWithoutPayloads(page, waiting === "its module", address)
    if (embedded)
      await expect(page.locator("html")).toHaveAttribute("data-wallet-test-sdk", "pending")
    else await expect(account(page)).toBeVisible()
    if (waiting === "nothing")
      await expect(page.locator("#m-action .network-cost .sk")).toHaveCount(0)
    const coin = page.locator("dialog[open]")
    if (waiting === "nothing" && address.includes("coin")) {
      await expect(coin).toHaveCount(1)
      await page.keyboard.press("Escape")
      await expect(coin).toHaveCount(0)
    }
    await pressOverGacha(page, clickCount)
    await expect(profile(page)).toHaveCount(0)
    start()
    if (embedded)
      await page.evaluate(() => {
        sessionStorage.removeItem("wallet-test-signer-ready")
        window.dispatchEvent(new Event("wallet-test-signers-changed"))
      })
    await expect.poll(() => requests.signatures).toBe(1)
    await expect(action(page)).toHaveAttribute("data-purchase-step", "wallet")
    await expect(coin).toHaveCount(0)
    expect(requests).toEqual({ connects: embedded ? 0 : 2, signatures: 1 })
    expect(control.asked.quote).toBe(1)
    expect(control.asked.sendTransaction).toBeUndefined()
  })

for (const second of ["before the first one draws", "during the purchase"] as const)
  test(`a second Draw now over Gacha ${second} asks for no second signature`, async ({ page }) => {
    const { control, requests } = await setup(page)
    await signIn(page)
    const start = await openGachaWithoutPayloads(page, second === "before the first one draws")
    await expect(account(page)).toBeVisible()
    await pressOverGacha(page)
    if (second === "during the purchase") await expect.poll(() => requests.signatures).toBe(1)
    await expect(profile(page)).toHaveCount(0)
    await pressOverGacha(page)
    start()
    await expect.poll(() => requests.signatures).toBe(1)
    await expect(profile(page)).toHaveCount(0)
    await page.waitForTimeout(500)
    await expect(action(page)).toHaveAttribute("data-purchase-step", "wallet")
    expect(requests).toEqual({ connects: 2, signatures: 1 })
    expect(control.asked.quote).toBe(1)
  })

for (const address of ["/?lang=en", "/?lang=en#m-action"])
  test(`Profile arriving after Draw now over Gacha at ${address} does not take its place`, async ({
    page,
  }) => {
    const { control, requests } = await setup(page)
    await signIn(page)
    const arrival = Promise.withResolvers<void>()
    const asked = Promise.withResolvers<void>()
    const answered = Promise.withResolvers<void>()
    await page.route(
      (url) => url.pathname === "/profile" && url.searchParams.has("_rsc"),
      async (route) => {
        asked.resolve()
        await arrival.promise
        await route.fallback().catch(() => {})
        answered.resolve()
      },
    )
    await page.goto(address)
    await expect(account(page)).toBeVisible()
    await expect(page.locator("#m-action .network-cost .sk")).toHaveCount(0)
    await page.locator("#main-navigation").getByRole("link", { name: "Profile" }).click()
    // The router starts after the frame that shows the opening screen.
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 100))),
    )
    await asked.promise
    await profile(page).getByRole("link", { name: "Draw now", exact: true }).click()
    arrival.resolve()
    await answered.promise
    await page.waitForTimeout(1000)
    await expect(page).toHaveURL(address)
    await expect(profile(page)).toHaveCount(0)
    await expect.poll(() => requests.signatures).toBe(1)
    await expect(action(page)).toHaveAttribute("data-purchase-step", "wallet")
    expect(requests).toEqual({ connects: 2, signatures: 1 })
    expect(control.asked.quote).toBe(1)
  })

for (const funded of [true, false])
  test(`Gacha arriving again after Draw now over it keeps ${funded ? "the purchase" : "the Add SOL sheet"}`, async ({
    page,
  }) => {
    const { control, requests } = await setup(page)
    await signIn(page)
    if (!funded) control.balance = 0
    // The press takes back the way to Profile, so the router loads Gacha again.
    const gacha = Promise.withResolvers<void>()
    await page.route(
      (url) => url.searchParams.has("_rsc"),
      async (route) => {
        if (new URL(route.request().url()).pathname !== "/") return
        await gacha.promise
        await route.fallback().catch(() => {})
      },
    )
    await page.goto("/?lang=en")
    await expect(account(page)).toBeVisible()
    await expect(page.locator("#m-action .network-cost .sk")).toHaveCount(0)
    await page.locator("#main-navigation").getByRole("link", { name: "Profile" }).click()
    // The router starts after the frame that shows the opening screen.
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 100))),
    )
    await profile(page).getByRole("link", { name: "Draw now", exact: true }).click()
    const sheet = page.getByRole("dialog", { name: "Add SOL", exact: true })
    if (funded) await expect.poll(() => requests.signatures).toBe(1)
    else await expect(sheet).toBeVisible()
    // The page listens before Gacha's answer is let go: it cannot hear an arrival that is already over.
    await page.evaluate(() => {
      const arrived = new Promise<void>((resolve) =>
        document.addEventListener("luster-route", () => resolve(), { once: true }),
      )
      Object.assign(window, { arrived })
    })
    gacha.resolve()
    await page.evaluate(() => (window as unknown as { arrived: Promise<void> }).arrived)
    await page.waitForTimeout(500)
    await expect(sheet).toHaveCount(funded ? 0 : 1)
    await expect(page).toHaveURL("/?lang=en")
    await expect(action(page)).toHaveAttribute("data-purchase-step", funded ? "wallet" : "ready")
    expect(requests).toEqual(
      funded ? { connects: 2, signatures: 1 } : { connects: 1, signatures: 0 },
    )
  })

/** Keeps Profile on its way, also when Gacha asks for it ahead of the press, until the returned function runs. */
async function holdProfile(page: Page, fetched?: () => void) {
  const arrival = Promise.withResolvers<void>()
  await page.route(
    (url) => url.pathname === "/profile" && url.searchParams.has("_rsc"),
    async (route) => {
      const response = fetched ? await route.fetch() : undefined
      fetched?.()
      await arrival.promise
      await (response ? route.fulfill({ response }) : route.fallback()).catch(() => {})
    },
  )
  return arrival.resolve
}

for (const width of [1440, 390]) {
  /** Opens Profile and moves the pointer onto its Draw now. Profile itself arrives with `arrive`. */
  async function aimAtOpening(
    page: Page,
    prepare?: (site: Site) => void | Promise<void>,
    from = "/?lang=en",
  ) {
    await page.setViewportSize({ width, height: 844 })
    const site = await setup(page)
    await signIn(page)
    await expect(balance(page)).toHaveText("1.0000 SOL")
    await prepare?.(site)
    const release = await holdProfile(page)
    await page.goto(from)
    await expect(account(page)).toBeVisible()
    await expect(page.locator("#m-action .network-cost .sk")).toHaveCount(0)
    await page.locator("#main-navigation").getByRole("link", { name: "Profile" }).click()
    await profile(page).getByRole("link", { name: "Draw now", exact: true }).hover()
    await expect(page).toHaveURL(from)
    const arrive = async () => {
      release()
      await expect(page).toHaveURL("/profile?lang=en")
      await expect(page.locator("#content > .profile")).toBeAttached()
    }
    return { ...site, arrive }
  }
  const settledProfile = async (page: Page) => {
    await expect(page.locator("[data-route-skeleton]")).toHaveCount(0)
    await expect(page.locator("#content")).not.toHaveAttribute("data-pending")
    await expect(profile(page)).toHaveCount(1)
    await expect(profile(page).getByRole("link", { name: short(address) })).toBeVisible()
    await expect(balance(page)).toBeVisible()
    await expect(page.getByRole("radio", { name: "Coins", exact: true })).toBeChecked()
  }

  test(`Draw now held over Gacha while Profile arrives asks for one signature at ${width}px`, async ({
    page,
  }) => {
    const { control, requests, arrive } = await aimAtOpening(page)
    await page.mouse.down()
    await arrive()
    expect(requests.signatures).toBe(0)
    await page.mouse.up()
    await expect(page).toHaveURL("/?lang=en")
    await expect.poll(() => requests.signatures).toBe(1)
    await expect(action(page)).toHaveAttribute("data-purchase-step", "wallet")
    await page.waitForTimeout(500)
    expect(requests).toEqual({ connects: 2, signatures: 1 })
    expect(control.asked.quote).toBe(1)
    expect(control.asked.sendTransaction).toBeUndefined()
  })

  test(`a second Draw now after the press held over Gacha asks for no second signature at ${width}px`, async ({
    page,
  }) => {
    // Start at a distinct URL so the initial document cannot supply the next Gacha payload.
    // Intercept the prefetch too, so both presses land before Gacha.
    const gacha = Promise.withResolvers<void>()
    const asked = Promise.withResolvers<void>()
    const { control, requests, arrive } = await aimAtOpening(
      page,
      async () => {
        await page.route(
          (url) => url.pathname === "/" && url.searchParams.has("_rsc"),
          async (route) => {
            asked.resolve()
            await gacha.promise
            await route.fallback().catch(() => {})
          },
        )
      },
      "/?lang=en&from=menu",
    )
    const pressId = () =>
      page.evaluate(() => JSON.parse(sessionStorage.getItem("luster-open-free") ?? "null")?.id)
    await page.mouse.down()
    await arrive()
    await page.mouse.up()
    await expect.poll(pressId).toBeTruthy()
    const first = await pressId()
    await settledProfile(page)
    await expect(page).toHaveURL("/profile?lang=en")
    await profile(page).getByRole("link", { name: "Draw now", exact: true }).click()
    await expect.poll(async () => ![undefined, first].includes(await pressId())).toBe(true)
    expect(requests.signatures).toBe(0)
    await asked.promise
    gacha.resolve()
    await expect(page).toHaveURL("/?lang=en")
    await expect.poll(() => requests.signatures).toBe(1)
    await page.waitForTimeout(500)
    await expect(action(page)).toHaveAttribute("data-purchase-step", "wallet")
    expect(requests).toEqual({ connects: 2, signatures: 1 })
    expect(control.asked.quote).toBe(1)
  })

  test(`Draw now over Gacha released outside after Profile arrives does nothing at ${width}px`, async ({
    page,
  }) => {
    const { control, requests, arrive } = await aimAtOpening(page)
    await page.mouse.down()
    await arrive()
    const opening = page.locator('[data-route-skeleton="/profile"]')
    await expect(opening.getByRole("radio", { name: "Coins", exact: true })).toBeChecked()
    await expect(opening.locator("#p-pulls")).toBeHidden()
    await page.mouse.move(width / 2, 90)
    await page.mouse.up()
    await settledProfile(page)
    await page.waitForTimeout(500)
    await expect(page).toHaveURL("/profile?lang=en")
    expect(await page.evaluate(() => sessionStorage.getItem("luster-open-free"))).toBeNull()
    expect(requests).toEqual({ connects: 1, signatures: 0 })
    expect(control.asked.quote).toBeUndefined()
  })

  if (width === 1440)
    test("Profile becomes usable if the window loses focus during a press", async ({ page }) => {
      const { control, requests, arrive } = await aimAtOpening(page)
      await page.mouse.down()
      await arrive()
      await expect(page.locator('[data-route-skeleton="/profile"]')).toBeVisible()
      // Leaving the window may deliver blur without a pointerup.
      await page.evaluate(() => window.dispatchEvent(new Event("blur")))
      await settledProfile(page)
      expect(requests).toEqual({ connects: 1, signatures: 0 })
      expect(control.asked.quote).toBeUndefined()
    })

  if (width === 1440)
    for (const navigation of ["the keyboard", "Back"] as const)
      test(`Market settings open after leaving Profile with ${navigation}`, async ({
        browserName,
        page,
      }) => {
        const market = "/market?lang=en"
        const { control, requests, arrive } = await aimAtOpening(page, undefined, market)
        await page.mouse.down()
        await arrive()
        await expect(page.locator('[data-route-skeleton="/profile"]')).toBeVisible()

        if (navigation === "Back") await page.evaluate(() => history.back())
        else {
          const nav = page.locator("#main-navigation")
          const marketLink = nav.getByRole("link", { name: "Market" })
          await nav.getByRole("link", { name: "Gacha" }).focus()
          const tab = browserName === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab"
          await page.keyboard.press(tab)
          await expect(marketLink).toBeFocused()
          await page.keyboard.press("Enter")
        }

        await expect(page).toHaveURL(market)
        const settings = page.locator("#market-sort-filter")
        await expect(settings).toBeEnabled({ timeout: 5_000 })
        await settings.press("Enter")
        await expect(page.getByRole("dialog", { name: "Sort & filter" })).toBeVisible()
        await page.mouse.up()
        await expect(page).toHaveURL(market)
        expect(await page.evaluate(() => sessionStorage.getItem("luster-open-free"))).toBeNull()
        expect(requests).toEqual({ connects: 1, signatures: 0 })
        expect(control.asked.quote).toBeUndefined()
      })

  for (const reason of ["closed", "short of SOL"] as const)
    test(`Draw now held over Gacha while Profile arrives opens no wallet when the draw is ${reason} at ${width}px`, async ({
      page,
    }) => {
      const { control, requests, arrive } = await aimAtOpening(page, ({ control }) => {
        if (reason === "closed") control.intake = "stopped"
        else control.balance = 0
      })
      await page.mouse.down()
      await arrive()
      await page.mouse.up()
      await expect(page).toHaveURL("/?lang=en")
      await expect(page.getByRole("dialog", { name: "Add SOL", exact: true })).toHaveCount(
        reason === "short of SOL" ? 1 : 0,
      )
      await expect(draw(page)).toHaveText(reason === "closed" ? "Not open now" : "Draw now")
      await page.waitForTimeout(500)
      expect(requests).toEqual({ connects: 1, signatures: 0 })
      expect(control.asked.quote).toBeUndefined()
    })
}

test("Profile controls work after going back to Profile", async ({ page }) => {
  const { control, requests } = await setup(page)
  await signIn(page)
  // Give the history entry its own URL so the next Profile visit needs a new response.
  const previous = "/profile?lang=en&from=history"
  const arrival = Promise.withResolvers<void>()
  await page.route(
    (url) =>
      url.pathname === "/profile" && url.searchParams.has("_rsc") && !url.searchParams.has("from"),
    async (route) => {
      await arrival.promise
      await route.fallback().catch(() => {})
    },
  )
  try {
    await page.goto(previous)
    await expect(profile(page).getByRole("link", { name: short(address) })).toBeVisible()
    const nav = page.locator("#main-navigation")
    await nav.getByRole("link", { name: "Market" }).click()
    await expect(page).toHaveURL("/market?lang=en")
    await expect(page.locator("#market-sort-filter")).toBeEnabled()
    await nav.getByRole("link", { name: "Profile" }).click()
    const opening = page.locator('[data-route-skeleton="/profile"]')
    await opening.getByRole("link", { name: "Draw now", exact: true }).hover()
    await page.mouse.down()
    await expect(page).toHaveURL("/market?lang=en")

    await page.evaluate(() => history.back())
    await expect(page).toHaveURL(previous)
    await expect(opening).toHaveCount(0, { timeout: 5_000 })
    await expect(profile(page).getByRole("link", { name: short(address) })).toBeVisible()
    const pulls = page.getByRole("radio", { name: "Pulls", exact: true })
    await pulls.press("Space")
    await expect(pulls).toBeChecked()
    await expect(page.locator("#p-pulls")).toBeVisible()
    expect(requests.signatures).toBe(0)
    expect(control.asked.quote).toBeUndefined()

    await page.mouse.up()
    await expect(page).toHaveURL(previous)
    expect(await page.evaluate(() => sessionStorage.getItem("luster-open-free"))).toBeNull()
    expect(requests.signatures).toBe(0)
    expect(control.asked.quote).toBeUndefined()
  } finally {
    arrival.resolve()
  }
})

for (const change of ["30 seconds pass", "the buyer signs out"] as const)
  test(`Draw now over Gacha starts no draw when ${change} before its module`, async ({ page }) => {
    const { control, requests } = await setup(page)
    await signIn(page)
    const start = await openGachaWithoutPayloads(page, true)
    await expect(account(page)).toBeVisible()
    await pressOverGacha(page)
    await expect(profile(page)).toHaveCount(0)
    if (change === "30 seconds pass")
      await page.evaluate(() => {
        const now = Date.now.bind(Date)
        Date.now = () => now() + 30_000
      })
    else {
      await account(page).click()
      await page.getByRole("menuitem", { name: "Sign out" }).click()
      await expect(account(page)).toHaveCount(0)
    }
    start()
    await expect(page.locator("#m-action .network-cost .sk")).toHaveCount(0)
    await expect(draw(page)).toHaveText("Draw now")
    await page.waitForTimeout(500)
    await expect(toast(page).filter({ hasText: "Can’t check now" })).toHaveCount(
      change === "30 seconds pass" ? 1 : 0,
    )
    expect(requests).toEqual({ connects: 1, signatures: 0 })
    expect(control.asked.quote).toBeUndefined()
  })

for (const [reason, shown] of [
  ["closed", "Not open now"],
  ["sold out", "All coins drawn"],
  ["short of SOL", "Draw now"],
] as const)
  test(`Draw now pressed while Profile loads opens no wallet when the draw is ${reason}`, async ({
    page,
  }) => {
    const { chain, control, requests } = await setup(page)
    await signIn(page)
    if (reason === "closed") control.intake = "stopped"
    if (reason === "sold out") await chain.set({ stock: 0n })
    if (reason === "short of SOL") control.balance = 0
    const start = await pressBeforeStart(page)
    await expect(page).toHaveURL("/?lang=en")
    start()
    await expect(page.getByRole("dialog", { name: "Add SOL", exact: true })).toHaveCount(
      reason === "short of SOL" ? 1 : 0,
    )
    await expect(draw(page)).toHaveText(shown)
    await page.waitForTimeout(500)
    expect(requests).toEqual({ connects: 1, signatures: 0 })
    expect(control.asked.quote).toBeUndefined()
  })

for (const press of ["an old", "a new-tab", "a signed-out"] as const)
  test(`${press} press while Profile loads starts no draw on Gacha`, async ({ context, page }) => {
    const { control, requests } = await setup(page)
    if (press !== "a signed-out") await signIn(page)
    const { connects } = requests
    // Gacha's clock runs ahead. A simulated clock would also hide how the page was opened.
    if (press === "an old")
      await page.addInitScript((age) => {
        const now = Date.now.bind(Date)
        if (location.pathname === "/") Date.now = () => now() + age
      }, 30_000)
    // The fixtures belong to the page under test.
    context.on("page", (tab) => void tab.close())
    const newTab = press === "a new-tab"
    const start = await pressBeforeStart(page, { modifiers: newTab ? ["ControlOrMeta"] : [] })
    if (newTab) {
      start()
      await expect(account(page)).toBeVisible()
      await expect(page).toHaveURL("/profile?lang=en")
      await page.locator("#main-navigation").getByRole("link", { name: "Gacha" }).click()
    }
    await expect(page).toHaveURL("/?lang=en")
    start()
    await expect(page.locator("#m-action .network-cost .sk")).toHaveCount(0)
    await expect(draw(page)).toBeEnabled()
    await expect(draw(page)).toHaveText("Draw now")
    await page.waitForTimeout(500)
    await expect(toast(page).filter({ hasText: "Can’t check now" })).toHaveCount(
      press === "an old" ? 1 : 0,
    )
    expect(requests).toEqual({ connects, signatures: 0 })
    expect(control.asked.quote).toBeUndefined()
  })

for (const [index, { path, selected }] of [
  { path: "/", selected: buyer },
  { path: "/", selected: other },
  { path: "/market", selected: buyer },
  { path: "/market", selected: other },
].entries())
  test(`handles sign-in updates (${index + 1})`, async ({ context, page }) => {
    const wallets = [linked(other), linked(buyer)]
    await setup(page, wallets)
    await signIn(page)
    await expect(reconnect(page)).toBeVisible()

    const tab = await context.newPage()
    const { control, requests } = await setup(tab, wallets, undefined, undefined, selected)
    await tab.goto(path + "?lang=en")
    await expect(account(tab)).toBeVisible()
    await reconnect(page).click()
    await connect(page).click()
    await expect(balance(page)).toHaveText("1.0000 SOL")
    const readAccount = (storage: "localStorage" | "sessionStorage", key: string) =>
      tab.evaluate(({ storage, key }) => JSON.parse(window[storage].getItem(key) ?? "null"), {
        storage,
        key,
      })
    await expect.poll(() => readAccount("localStorage", drawAccountKey)).toMatchObject({ address })
    expect(await readAccount("sessionStorage", tabAccountKey)).toMatchObject({ address: null })
    if (selected === other)
      await tab.evaluate(() => sessionStorage.setItem("wallet-connect-mode", "other"))

    const button = path === "/" ? draw(tab) : tab.getByRole("link", { name: "Draw now" }).first()
    await button.click()
    await expect(connect(tab)).toBeVisible({ timeout: 5_000 })
    expect(requests).toEqual({ connects: 0, signatures: 0 })
    expect(control.asked.quote).toBeUndefined()
    await connect(tab).click()
    await expect(tab.locator("html")).toHaveAttribute(
      "data-wallet-test-connected",
      selected.toBase58(),
    )
    if (selected === other) {
      await expect(action(tab)).toHaveAttribute("data-purchase-step", "ready")
      expect(requests.signatures).toBe(0)
      expect(control.asked.quote).toBeUndefined()
      await draw(tab).click()
    }
    await expect.poll(() => requests.signatures, { timeout: 5_000 }).toBe(1)
    expect(requests.connects).toBe(1)
    expect(control.asked.quote).toBe(1)
    expect(control.asked.sendTransaction).toBeUndefined()
  })

for (const [index, path] of ["/market", "/coins/10"].entries())
  test(`handles sign-in updates (${index + 5})`, async ({ context, page }) => {
    const wallets = [linked(other), linked(buyer)]
    const { control, requests } = await setup(page, wallets, undefined, undefined, other)
    await signIn(page)
    await expect(reconnect(page)).toBeVisible()

    const tab = await context.newPage()
    await setup(tab, wallets)
    await tab.goto("/profile?lang=en")
    await expect(reconnect(tab)).toBeVisible()
    await reconnect(page).click()
    await connect(page).click()
    await expect(balance(page)).toHaveText("1.0000 SOL")
    await tab.evaluate(() => sessionStorage.setItem("wallet-connect-mode", "other"))
    await reconnect(tab).click()
    await connect(tab).click()
    await expect(balance(tab)).toHaveText("1.0000 SOL")

    const selected = other.toBase58()
    await page.evaluate(() => sessionStorage.setItem("wallet-connect-mode", "other"))
    const connectionsBeforeDraw = requests.connects
    const start = await holdPageScripts(page)
    try {
      await page.goto(path + "?lang=en", { waitUntil: "commit" })
      const saved = await page.evaluate(
        ({ shared, local }) => ({
          shared: JSON.parse(localStorage.getItem(shared) ?? "null"),
          local: JSON.parse(sessionStorage.getItem(local) ?? "null"),
        }),
        { shared: drawAccountKey, local: tabAccountKey },
      )
      expect(saved).toMatchObject({ shared: { address: selected }, local: { address } })
      await page
        .getByRole("link", { name: "Draw now", exact: true })
        .first()
        .click({ noWaitAfter: true })
      await expect(page).toHaveURL(/\/\?lang=en(?:#.*)?$/, { timeout: 5_000 })
      const intent = await page.evaluate(
        (key) => JSON.parse(sessionStorage.getItem(key) ?? "null"),
        drawIntentKey,
      )
      expect(intent).toMatchObject({ account: { address: selected } })
      expect(intent.shown).toBeUndefined()
    } finally {
      start()
    }
    await expect.poll(() => requests.signatures).toBe(1)
    await expect(page.locator("html")).toHaveAttribute("data-wallet-test-connected", selected)
    expect(requests.connects - connectionsBeforeDraw).toBe(1)
    expect(control.asked.quote).toBe(1)
    expect(control.asked.sendTransaction).toBeUndefined()
  })

test("choosing the first wallet requires a readable balance before it can sign", async ({
  page,
}) => {
  const { control, requests } = await setup(page, [linked(other), linked(buyer)])
  await signIn(page)
  await page.goto("/?lang=en")
  let readable = false
  await page.route(clusters.devnet.rpc + "**", (route) => {
    const { method } = route.request().postDataJSON()
    return method === "getBalance" && !readable
      ? route.fulfill({ status: 429, body: "Too many requests" })
      : route.fallback()
  })
  await draw(page).click()
  await connect(page).click()
  await expect(toast(page)).toContainText("Can’t check now")
  expect(requests.signatures).toBe(0)
  expect(control.asked.quote).toBeUndefined()
  readable = true
  await draw(page).click()
  await expect.poll(() => requests.signatures).toBe(1)
  expect(control.asked.quote).toBe(1)
})

for (const mode of ["locked", "late", "wrong", "cancel"] as const) {
  test(`a ${mode} wallet never requests a quote, and the next press can recover`, async ({
    page,
  }) => {
    const { control, requests } = await setup(page)
    await signIn(page)
    await page.goto("/?lang=en")
    await page.evaluate((mode) => sessionStorage.setItem("wallet-connect-mode", mode), mode)
    if (mode === "late") await page.clock.install()
    await draw(page).click()
    if (mode === "late") {
      await expect.poll(() => requests.connects).toBe(2)
      await page.clock.fastForward(12_000)
      await expect(action(page)).toHaveAttribute("data-purchase-step", "wallet", { timeout: 2_000 })
      await expect(draw(page)).toHaveText("Draw now")
      await page.clock.fastForward(49_000)
    }
    await expect(action(page)).toHaveAttribute("data-purchase-step", "ready", { timeout: 18_000 })
    await expect(draw(page)).toHaveText("Draw now", { timeout: 18_000 })
    if (mode === "cancel") {
      await expect(spoken(page)).toHaveText("Wallet not connected. Nothing was sent.")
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
    if (mode === "late") {
      await page.evaluate(() => window.dispatchEvent(new Event("wallet-test-approve")))
      await page.clock.fastForward(1000)
      await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
      await expect(draw(page)).toHaveText("Draw now")
      expect(requests.signatures).toBe(0)
      expect(control.asked.quote).toBeUndefined()
    }
    if (mode === "cancel") await draw(page).click()
    else await toast(page).getByRole("button", { name: "Retry" }).click()
    await expect.poll(() => requests.signatures).toBe(1)
    expect(control.asked.quote).toBe(1)
    expect(control.asked.sendTransaction).toBeUndefined()
  })
}

test("reconnect accepts the displayed account when the wallet returns it second", async ({
  page,
}) => {
  const { control, requests } = await setup(page)
  await signIn(page)
  await page.goto("/?lang=en")
  await page.evaluate(() => sessionStorage.setItem("wallet-connect-mode", "many"))
  await draw(page).click()
  await expect.poll(() => requests.signatures).toBe(1)
  expect(control.asked.quote).toBe(1)
  expect(control.asked.sendTransaction).toBeUndefined()
})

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
  await account(page).click()
  await page.getByRole("menuitem", { name: "Add SOL" }).click()
  const unresolved = page.getByRole("dialog", { name: "Add SOL" })
  await expect(unresolved.getByRole("link", { name: "Go to Profile" })).toBeVisible()
  await expect(unresolved.getByRole("button", { name: "Copy address" })).toHaveCount(0)
  await expect(unresolved.getByRole("link", { name: /Faucet/ })).toHaveCount(0)
  await unresolved.getByRole("link", { name: "Go to Profile" }).click()
  await expect(unresolved).toHaveCount(0)
  await expect(page).toHaveURL(/\/profile\?lang=en$/)
  await expect(reconnect(page)).toBeFocused()
  await page.evaluate(() => sessionStorage.setItem("wallet-connect-mode", "wrong"))
  await reconnect(page).click()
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
  await profile(page).getByRole("button", { name: "Add SOL" }).click()
  await expectExternalDeposit(unresolved, "Back to page")
  await unresolved.getByRole("button", { name: "Close" }).click()
  await expect(unresolved).toHaveCount(0)
  await page.reload()
  await expect(profile(page).getByRole("link", { name: short(address) })).toBeVisible()
  expect(requests.connects).toBe(3)
})

for (const failure of ["wrong", "locked"] as const)
  test(`Profile can recheck the same trading wallet from Add SOL after reload (${failure})`, async ({
    page,
  }) => {
    const { control, requests } = await setup(page, [linked(other, 10, "privy"), linked(buyer)])
    await signIn(page)
    await page.reload()
    const add = profile(page).getByRole("button", { name: "Add SOL" })
    const sheet = page.getByRole("dialog", { name: "Add SOL" })
    const checkConnection = sheet.getByRole("link", { name: "Check connection in Profile" })
    await expect(profile(page).getByRole("link", { name: short(address) })).toBeVisible()
    await add.press("Enter")
    await expect(sheet).toContainText("Could not verify the recipient.")
    await expect(sheet.locator("code, details, canvas, input")).toHaveCount(0)
    await expect(sheet.locator(".deposit-balance")).toHaveCount(0)
    await checkConnection.press("Enter")
    await expect(sheet).toHaveCount(0)
    await expect(reconnect(page)).toBeFocused()

    await page.evaluate((mode) => sessionStorage.setItem("wallet-connect-mode", mode), failure)
    await reconnect(page).press("Enter")
    await expect(toast(page)).toContainText(
      failure === "wrong" ? "A different wallet is connected." : "Couldn’t connect your wallet.",
    )
    await expect(reconnect(page)).toBeFocused()
    await add.press("Enter")
    await expect(sheet).toContainText("Could not verify the recipient.")
    await expect(sheet.locator(".deposit-balance, code, details, canvas, input")).toHaveCount(0)
    await sheet.getByRole("button", { name: "Back to page" }).press("Enter")
    await expect(add).toBeFocused()

    control.balance = 91_502_295
    await page.evaluate(() => sessionStorage.removeItem("wallet-connect-mode"))
    await reconnect(page).press("Enter")
    await expect(add).toBeFocused()
    await expect(reconnect(page)).toHaveCount(0)
    await add.press("Enter")
    await expect(sheet.locator(".deposit-balance b")).toHaveText("0.0915 SOL")
    await expect(sheet.locator("code, details, canvas, input")).toHaveCount(0)
    await expect(sheet.getByRole("button", { name: "Copy address" })).toHaveCount(0)
    expect(requests).toEqual({ connects: 3, signatures: 0 })
    expect(control.asked.quote).toBeUndefined()
    expect(control.asked.sendTransaction).toBeUndefined()
  })

test("same-wallet reconnect refreshes Profile before the old balance arrives", async ({ page }) => {
  const { control, requests } = await setup(page)
  await signIn(page)
  await expect(balance(page)).toHaveText("1.0000 SOL")
  const held = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let first = true
  await page.route(clusters.devnet.rpc + "**", async (route) => {
    const { id, method, params } = route.request().postDataJSON()
    if (!first || method !== "getBalance") return route.fallback()
    first = false
    expect(params).toEqual([address, { commitment: "confirmed" }])
    held.resolve()
    await release.promise
    await route.fulfill({
      headers: { "x-test-balance": "before-reconnect" },
      json: { jsonrpc: "2.0", id, result: { value: 0 } },
    })
  })
  try {
    await page.reload()
    await held.promise
    await expect(balance(page)).toHaveText("— SOL")
    control.balance = 91_502_295
    const add = profile(page).getByRole("button", { name: "Add SOL" })
    const drawNow = profile(page).getByRole("link", { name: "Draw now", exact: true })
    await reconnect(page).press("Enter")
    await expect(add).toBeFocused()
    await expect(balance(page)).toHaveText("0.0915 SOL", { timeout: 2_000 })
    await expect(drawNow).toHaveClass(/btn-primary/)
    await expect(add).toHaveClass(/btn-secondary/)

    const oldAnswer = page.waitForResponse(
      (response) => response.headers()["x-test-balance"] === "before-reconnect",
    )
    release.resolve()
    expect(await (await oldAnswer).finished()).toBeNull()
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    )
    await expect(balance(page)).toHaveText("0.0915 SOL")
    await expect(drawNow).toHaveClass(/btn-primary/)
    await add.press("Enter")
    const sheet = page.getByRole("dialog", { name: "Add SOL" })
    await expect(sheet.locator(".deposit-balance b")).toHaveText("0.0915 SOL")
    await expect(sheet.getByRole("button", { name: "Copy address" })).toHaveCount(0)
    expect(requests).toEqual({ connects: 2, signatures: 0 })
    expect(control.asked.quote).toBeUndefined()
    expect(control.asked.sendTransaction).toBeUndefined()
  } finally {
    release.resolve()
  }
})

test("Add SOL offers the embedded address only after the buyer changes from external SIWS", async ({
  page,
}) => {
  const embedded = other.toBase58()
  const choices = [linked(other, 20, "privy"), linked(buyer)]
  const { requests } = await setup(page, choices, undefined, "solana:mainnet")
  const written = await recordClipboard(page)
  const add = profile(page).getByRole("button", { name: "Add SOL" })
  const dialog = page.getByRole("dialog", { name: "Add SOL" })
  await signIn(page)
  await expect(profile(page).getByRole("link", { name: short(address) })).toBeVisible()
  await add.click()
  await expectExternalDeposit(dialog, "Back to page")
  await dialog.getByRole("button", { name: "Close" }).click()
  await expect(dialog).toHaveCount(0)
  await expect(add).toBeFocused()
  expect(written).toEqual([])

  await page.evaluate((linked) => {
    sessionStorage.setItem(
      "wallet-reload-test",
      JSON.stringify({ id: "wallet-reload-email", linked, email: "buyer@example.test" }),
    )
  }, choices)
  await account(page).click()
  await page.getByRole("menuitem", { name: "Sign out" }).click()
  await profile(page).getByRole("button", { name: "Sign in", exact: true }).click()
  await expect(profile(page).getByRole("link", { name: short(embedded) })).toBeVisible()
  await add.click()
  await expect(dialog).toContainText("Luster wallet")
  await expect(dialog.locator(".deposit-balance")).toContainText("1.0000 SOL")
  await expect(dialog).not.toContainText(short(address))
  await dialog.getByRole("button", { name: "Copy address" }).click()
  await expect.poll(() => written).toEqual([embedded])
  expect(requests).toEqual({ connects: 1, signatures: 0 })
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

test("an embedded wallet with an external account waits for Privy to load the signer", async ({
  page,
}) => {
  const { requests } = await setup(
    page,
    [linked(other, 20, "privy"), linked(buyer)],
    "buyer@example.test",
  )
  await signIn(page)
  await expect(profile(page).getByRole("link", { name: short(other.toBase58()) })).toBeVisible()
  await page.evaluate(() => sessionStorage.setItem("wallet-test-signer-ready", "false"))
  await page.reload()
  await expect(page.locator("html")).toHaveAttribute("data-wallet-test-sdk", "pending")
  await expect(account(page)).toHaveCount(0)
  await expect(balance(page).locator(".sk")).toHaveText("— SOL")
  await expect(profile(page).getByRole("link", { name: short(other.toBase58()) })).toHaveCount(0)
  await expect(profile(page).getByRole("button", { name: "Add SOL" })).toBeDisabled()
  expect(requests.connects).toBe(0)
  await page.evaluate(() => {
    sessionStorage.removeItem("wallet-test-signer-ready")
    window.dispatchEvent(new Event("wallet-test-signers-changed"))
  })
  await expect(profile(page).getByRole("link", { name: short(other.toBase58()) })).toBeVisible()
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
  await expect(action(page)).toHaveAttribute("data-purchase-step", "confirming")
  await expect.poll(() => control.asked.getSignatureStatuses).toBeGreaterThan(0)
  expect(requests).toEqual({ connects: 1, signatures: 0 })
  expect(control.asked.quote).toBeUndefined()
  expect(control.asked.sendTransaction).toBeUndefined()
})

test("a Solana wallet reconnects even if a wallet for another chain has the same name", async ({
  page,
}) => {
  const { control, requests } = await setup(page)
  await signIn(page)
  await page.evaluate(() => sessionStorage.setItem("wallet-test-sui", "true"))
  await page.goto("/?lang=en")
  await draw(page).click()
  await expect.poll(() => requests.signatures).toBe(1)
  expect(control.asked.quote).toBe(1)
})

test("a mixed-case wallet name returned by Privy reconnects directly", async ({ page }) => {
  const { control, requests } = await setup(page, [linked(buyer, 20, "Reload Test Wallet")])
  await signIn(page)
  await page.goto("/?lang=en")
  await draw(page).click()
  await expect.poll(() => requests.signatures).toBe(1)
  await expect(connect(page)).toHaveCount(0)
  expect(requests.connects).toBe(2)
  expect(control.asked.quote).toBe(1)
  expect(control.asked.sendTransaction).toBeUndefined()
})

test("signing out cancels a wallet connection without a failure toast or purchase", async ({
  page,
}) => {
  const { control, requests } = await setup(page)
  await signIn(page)
  await page.goto("/?lang=en")
  await page.evaluate(() => sessionStorage.setItem("wallet-connect-mode", "late"))
  await draw(page).click()
  await expect.poll(() => requests.connects).toBe(2)
  await account(page).click()
  await page.getByRole("menuitem", { name: "Sign out" }).click()
  await expect(account(page)).toHaveCount(0)
  await page.evaluate(() => window.dispatchEvent(new Event("wallet-test-approve")))
  await expect(page.locator("html")).toHaveAttribute("data-wallet-test-connected", address)
  await expect(toast(page)).toHaveCount(0)
  expect(await remembered(page)).toBeNull()
  expect(requests.signatures).toBe(0)
  expect(control.asked.quote).toBeUndefined()
  expect(control.asked.sendTransaction).toBeUndefined()
})

test("signing out after choosing a wallet discards the draw before another buyer signs in", async ({
  page,
}) => {
  const { control, requests } = await setup(page, [linked(other), linked(buyer)])
  await signIn(page)
  await page.goto("/?lang=en")
  const balanceWaiting = Promise.withResolvers<void>()
  const releaseBalance = Promise.withResolvers<void>()
  await page.route(clusters.devnet.rpc + "**", async (route) => {
    const { method, params } = route.request().postDataJSON()
    if (method === "getBalance" && params[0] === address) {
      balanceWaiting.resolve()
      await releaseBalance.promise
    }
    return route.fallback()
  })
  const countLogins = () => page.locator("html").getAttribute("data-wallet-test-logins")
  try {
    await draw(page).click()
    await connect(page).click()
    await balanceWaiting.promise
    expect(await remembered(page)).toBe(address)
    await account(page).click()
    await page.evaluate((wallet) => {
      sessionStorage.setItem(
        "wallet-reload-test",
        JSON.stringify({ id: "wallet-reload-next-user", linked: [wallet] }),
      )
      sessionStorage.setItem("wallet-connect-mode", "wrong")
      const root = document.documentElement
      root.dataset.walletTestLogins = "0"
      window.addEventListener("wallet-test-login", () => {
        root.dataset.walletTestLogins = String(Number(root.dataset.walletTestLogins) + 1)
      })
    }, linked(wrong))
    await page.getByRole("menuitem", { name: "Sign out" }).click()
    const signInControl = page.getByRole("button", { name: "Sign in", exact: true })
    await expect(signInControl).toBeVisible({ timeout: 2000 })
    expect(await countLogins()).toBe("0")
    releaseBalance.resolve()
    await signInControl.click()
    await expect(account(page)).toBeVisible()
    await account(page).click()
    await expect(page.locator("#menu-account")).toContainText(short(wrong.toBase58()))
    await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
    await expect(draw(page)).toHaveText("Draw now")
    expect(await countLogins()).toBe("1")
    expect(control.asked.quote).toBeUndefined()
    expect(requests.signatures).toBe(0)
    expect(control.asked.sendTransaction).toBeUndefined()
  } finally {
    releaseBalance.resolve()
  }
})

test("changing buyers before intake returns discards the unselected buyer's draw", async ({
  page,
}) => {
  const { control, requests } = await setup(page, [linked(other), linked(buyer)])
  await signIn(page)
  await page.goto("/?lang=en")
  await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
  await expect(draw(page)).toHaveText("Draw now")
  await expect(draw(page)).toBeEnabled()
  const intakeWaiting = Promise.withResolvers<void>()
  const releaseIntake = Promise.withResolvers<void>()
  await page.route("**/api/gacha/status", async (route) => {
    intakeWaiting.resolve()
    await releaseIntake.promise
    return route.fallback()
  })
  try {
    await draw(page).click()
    await intakeWaiting.promise
    await expect(action(page)).toHaveAttribute("data-purchase-step", "preparing")
    await expect(draw(page)).toHaveText("Draw now")
    await account(page).click()
    await page.evaluate(
      (wallets) => {
        sessionStorage.setItem(
          "wallet-reload-test",
          JSON.stringify({ id: "wallet-reload-next-user", linked: wallets }),
        )
        sessionStorage.setItem("wallet-connect-mode", "wrong")
      },
      [linked(wrong), linked(other)],
    )
    await page.getByRole("menuitem", { name: "Sign out" }).click()
    await page.getByRole("button", { name: "Sign in", exact: true }).click()
    await expect(account(page)).toBeVisible()
    releaseIntake.resolve()

    await expect(action(page)).toHaveAttribute("data-purchase-step", "ready", { timeout: 4000 })
    await expect(draw(page)).toHaveText("Draw now", { timeout: 4000 })
    await expect(connect(page)).toHaveCount(0)
    await page.evaluate(() => window.dispatchEvent(new Event("wallet-test-reconnect")))
    await connect(page).click()
    await expect(page.locator("html")).toHaveAttribute("data-wallet-test-reconnect", "connected")
    expect(
      await page.evaluate(() =>
        localStorage.getItem("luster-wallet-selection:wallet-reload-next-user"),
      ),
    ).toBe(wrong.toBase58())
    await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
    await expect(draw(page)).toHaveText("Draw now")
    await expect(draw(page)).toBeEnabled()
    expect(control.asked.quote).toBeUndefined()
    expect(requests.signatures).toBe(0)
    expect(control.asked.sendTransaction).toBeUndefined()
  } finally {
    releaseIntake.resolve()
  }
})

test("changing buyers while Gacha loads discards a draw from Market", async ({ page }) => {
  const { control, requests } = await setup(page)
  await signIn(page)
  await page.goto("/market?lang=en")
  await expect(account(page)).toBeVisible()
  const gachaWaiting = Promise.withResolvers<void>()
  const releaseGacha = Promise.withResolvers<void>()
  await page.route("**/_next/static/chunks/*.js", async (route) => {
    const response = await route.fetch()
    const script = await response.text()
    if (script.includes("Missing #") && script.includes("m-ev") && script.includes("m-recent")) {
      gachaWaiting.resolve()
      await releaseGacha.promise
    }
    return route.fulfill({ response })
  })
  const finishLogout = () =>
    page.evaluate(() => window.dispatchEvent(new Event("wallet-test-complete-logout")))
  try {
    await page.locator("a[data-free-draw]").click()
    await expect(page).toHaveURL(/\/\?lang=en$/)
    await gachaWaiting.promise
    expect(await page.evaluate(() => sessionStorage.getItem("luster-open-free"))).not.toBeNull()
    await expect(draw(page)).toBeDisabled()
    await page.evaluate(() => sessionStorage.setItem("wallet-test-logout", "hold"))
    await account(page).click()
    await page.getByRole("menuitem", { name: "Sign out" }).click()
    await expect(page.locator("html")).toHaveAttribute("data-wallet-test-logout", "waiting")
    await expect(account(page)).toBeVisible()
    expect.soft(await page.evaluate(() => sessionStorage.getItem("luster-open-free"))).toBeNull()
    await finishLogout()
    await page.evaluate(
      (wallet) => {
        sessionStorage.setItem(
          "wallet-reload-test",
          JSON.stringify({ id: "wallet-reload-next-user", linked: [wallet] }),
        )
        sessionStorage.setItem("wallet-connect-mode", "no-signer")
      },
      linked(wrong, 20, "different_test_wallet"),
    )
    await page.getByRole("button", { name: "Sign in", exact: true }).click()
    await expect(account(page)).toBeVisible()
    await account(page).click()
    await expect(page.locator("#menu-account")).toContainText(short(wrong.toBase58()))
    await expect(page.locator("#account-balance")).toHaveText("1.0000 SOL")
    await page.keyboard.press("Escape")
    const pendingDraw = await page.evaluate(() => sessionStorage.getItem("luster-open-free"))
    const connects = requests.connects
    releaseGacha.resolve()

    await expect(page.locator("#m-action .network-cost .sk")).toHaveCount(0)
    await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
    await expect(draw(page)).toBeEnabled({ timeout: 4000 })
    await expect(draw(page)).toHaveText("Draw now")
    await expect(connect(page)).toHaveCount(0)
    expect(pendingDraw).toBeNull()
    expect(requests.connects).toBe(connects)
    expect(control.asked.quote).toBeUndefined()
    expect(requests.signatures).toBe(0)
    expect(control.asked.sendTransaction).toBeUndefined()
  } finally {
    releaseGacha.resolve()
    await finishLogout().catch(() => {})
  }
})

test("a wallet without transaction signing cannot take a quote", async ({ page }) => {
  const { control, requests } = await setup(page)
  await signIn(page)
  await page.evaluate(() => sessionStorage.setItem("wallet-test-no-sign", "true"))
  await page.goto("/?lang=en")
  await draw(page).click()
  await expect(toast(page)).toContainText("Couldn’t connect your wallet.")
  expect(requests.signatures).toBe(0)
  expect(control.asked.quote).toBeUndefined()
  expect(control.asked.sendTransaction).toBeUndefined()
})

test("an embedded wallet can still ask for a purchase signature", async ({ page }) => {
  const { control, requests } = await setup(
    page,
    [linked(buyer, 20, "privy")],
    "buyer@example.test",
  )
  await signIn(page)
  await page.goto("/?lang=en")
  await draw(page).click()
  await expect.poll(() => requests.signatures).toBe(1)
  expect(requests.connects).toBe(0)
  expect(control.asked.quote).toBe(1)
  expect(control.asked.sendTransaction).toBeUndefined()
})

/** Presses Draw now with a wallet that refuses to sign, and waits until the buyer can draw again. */
async function refuseSignature(page: Page, wallet: FixtureWallet, email?: string) {
  const { control, requests } = await setup(page, [wallet], email)
  await signIn(page)
  await page.goto("/?lang=en")
  await page.evaluate(() => sessionStorage.setItem("wallet-test-refuse-signature", "true"))
  await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
  await draw(page).click()
  await expect.poll(() => requests.signatures).toBe(1)
  await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
  expect(control.asked.quote).toBe(1)
  expect(control.asked.sendTransaction).toBeUndefined()
  return control
}

test("an external wallet that refuses to sign shows one Devnet notice and announces nothing else", async ({
  page,
}) => {
  await refuseSignature(page, linked(buyer))
  await expect(toast(page)).toHaveCount(1)
  await expect(toast(page).getByRole("status")).toContainText("Luster runs on Solana Devnet.")
  await expect(spoken(page)).toBeEmpty()
})

test("an embedded wallet that refuses to sign only announces the cancelled signature", async ({
  page,
}) => {
  await refuseSignature(page, linked(buyer, 20, "privy"), "buyer@example.test")
  await expect(spoken(page)).toContainText("Signature cancelled. Nothing was sent.")
  await expect(toast(page)).toHaveCount(0)
})

test("a late refusal is never told to the next buyer who signs in", async ({ page }) => {
  const { control, requests } = await setup(page)
  await signIn(page)
  await page.goto("/?lang=en")
  await page.evaluate(() => sessionStorage.setItem("wallet-test-refuse-signature", "late"))
  await draw(page).click()
  await expect.poll(() => requests.signatures).toBe(1)
  await account(page).click()
  await page.getByRole("menuitem", { name: "Sign out" }).click()
  await page.getByRole("button", { name: "Sign in", exact: true }).waitFor()
  await page.evaluate((wallet) => {
    sessionStorage.setItem(
      "wallet-reload-test",
      JSON.stringify({ id: "wallet-reload-next-user", linked: [wallet] }),
    )
    sessionStorage.setItem("wallet-connect-mode", "wrong")
  }, linked(wrong))
  await page.getByRole("button", { name: "Sign in", exact: true }).click()
  await expect(account(page)).toBeVisible()
  await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
  await page.evaluate(() => window.dispatchEvent(new Event("wallet-test-refuse")))
  await expect(page.locator("html")).toHaveAttribute("data-wallet-test-refused", "true")
  // Long enough for a notice to appear.
  await page.waitForTimeout(1_000)
  await expect(toast(page)).toHaveCount(0)
  // Nothing about the refusal is read out either.
  await expect(spoken(page)).toBeEmpty()
  expect(control.asked.sendTransaction).toBeUndefined()
})

test("Gacha continues after a slow approval in the open Privy modal", async ({ page }) => {
  const { control, requests } = await setup(page, [linked(other), linked(buyer)])
  await signIn(page)
  await page.goto("/?lang=en")
  await page.clock.install()
  await draw(page).click()
  await expect(connect(page)).toBeVisible()
  await page.clock.fastForward(75_000)
  await expect(action(page)).toHaveAttribute("data-purchase-step", "wallet")
  await expect(draw(page)).toHaveText("Draw now")
  await expect(draw(page)).not.toHaveAttribute("aria-disabled")
  expect(requests.signatures).toBe(0)
  await expect(toast(page)).toHaveCount(0)
  expect(control.asked.quote).toBeUndefined()
  await connect(page).click()
  await expect.poll(() => requests.signatures).toBe(1)
  expect(await remembered(page)).toBe(address)
  expect(control.asked.quote).toBe(1)
  expect(control.asked.sendTransaction).toBeUndefined()
})

test("a connection open for five minutes expires the draw with one notice", async ({ page }) => {
  const { control, requests } = await setup(page, [linked(other), linked(buyer)])
  await signIn(page)
  await page.goto("/?lang=en")
  await page.clock.install()
  await draw(page).click()
  await expect(connect(page)).toBeVisible()

  await page.clock.fastForward(300_001)
  const expired = toast(page).filter({ hasText: "Can’t check now" })
  await expect(expired).toHaveCount(1)
  await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
  await connect(page).click()
  await expect(connect(page)).toHaveCount(0)
  await expect(expired).toHaveCount(1)
  expect(control.asked.quote).toBeUndefined()
  expect(requests.signatures).toBe(0)
  expect(control.asked.sendTransaction).toBeUndefined()
})

test("a draw waiting on an existing connection expires without another wallet prompt", async ({
  page,
}) => {
  const { control, requests } = await setup(page)
  await signIn(page)
  await page.goto("/market?lang=en")
  await expect(account(page)).toBeVisible()
  await page.clock.install()
  await page.evaluate(() => {
    sessionStorage.setItem("wallet-connect-mode", "late")
    window.dispatchEvent(new Event("wallet-test-reconnect"))
  })
  await expect.poll(() => requests.connects).toBe(2)
  await page.evaluate(() => {
    document.addEventListener(
      "luster-draw-intent",
      () => {
        const press = JSON.parse(sessionStorage.getItem("luster-open-free") ?? "null") as {
          at: number
        } | null
        if (!press) return
        const deadline = press.at + 30_000
        const timers: Window = window
        const schedule = timers.setTimeout.bind(timers)
        timers.setTimeout = (handler, delay, ...args) => {
          const timer = schedule(handler, delay, ...args)
          // The route can paint the draw button before it takes the press and schedules expiry.
          if (location.pathname === "/" && delay && Math.abs(Date.now() + delay - deadline) <= 5) {
            timers.setTimeout = schedule
            document.documentElement.dataset.drawDeadlineArmed = "true"
          }
          return timer
        }
      },
      { once: true },
    )
  })
  await page.locator("a[data-free-draw]").click()
  await expect(page).toHaveURL(/\/\?lang=en$/)
  await expect(page.locator("html")).toHaveAttribute("data-draw-deadline-armed", "true")
  await page.clock.fastForward(30_001)
  await expect(toast(page).filter({ hasText: "Can’t check now" })).toHaveCount(1)
  await page.evaluate(() => window.dispatchEvent(new Event("wallet-test-approve")))
  await expect(page.locator("html")).toHaveAttribute("data-wallet-test-reconnect", "connected")
  await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
  expect(requests).toEqual({ connects: 2, signatures: 0 })
  expect(control.asked.quote).toBeUndefined()
  await draw(page).click()
  await expect.poll(() => requests.signatures).toBe(1)
  expect(control.asked.quote).toBe(1)
  expect(control.asked.sendTransaction).toBeUndefined()
})

test("a second buyer can sign in during a connection without taking over the draw", async ({
  page,
}) => {
  const { control, requests } = await setup(page)
  await signIn(page)
  await page.goto("/?lang=en")
  await page.evaluate(() => sessionStorage.setItem("wallet-connect-mode", "late"))
  await draw(page).click()
  await expect.poll(() => requests.connects).toBe(2)
  await account(page).click()
  await page.getByRole("menuitem", { name: "Sign out" }).click()
  await page.getByRole("button", { name: "Sign in", exact: true }).waitFor()
  await page.evaluate((wallet) => {
    sessionStorage.setItem(
      "wallet-reload-test",
      JSON.stringify({ id: "wallet-reload-next-user", linked: [wallet] }),
    )
    sessionStorage.setItem("wallet-connect-mode", "wrong")
  }, linked(wrong))
  await page.getByRole("button", { name: "Sign in", exact: true }).click()
  await expect(account(page)).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new Event("wallet-test-approve")))
  await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
  await expect(toast(page)).toHaveCount(0)
  expect(requests.signatures).toBe(0)
  expect(control.asked.quote).toBeUndefined()
  expect(control.asked.sendTransaction).toBeUndefined()
})

test("repeated presses while a reconnected draw is signing request one signature", async ({
  page,
}) => {
  const { control, requests } = await setup(page, [linked(other), linked(buyer)])
  await signIn(page)
  await page.goto("/?lang=en")
  await draw(page).click()
  await connect(page).click()
  await expect.poll(() => requests.signatures).toBe(1)
  await draw(page).evaluate((button: HTMLButtonElement) => {
    button.click()
    button.click()
    button.click()
  })
  await expect(action(page)).toHaveAttribute("data-purchase-step", "wallet")
  expect(requests).toEqual({ connects: 2, signatures: 1 })
  expect(control.asked.quote).toBe(1)
  expect(control.asked.sendTransaction).toBeUndefined()
})

test("a Privy modal that never opens can be retried and closed", async ({ page }) => {
  await setup(page, [linked(other), linked(buyer)])
  await signIn(page)
  await page.evaluate(() => sessionStorage.setItem("wallet-test-modal", "never"))
  await page.clock.install()
  await reconnect(page).click()
  await expect(page.locator("html")).toHaveAttribute("data-wallet-test-modal", "blocked")
  await page.clock.fastForward(11_000)
  await expect(toast(page)).toContainText("Couldn’t connect your wallet.")
  await page.evaluate(() => sessionStorage.removeItem("wallet-test-modal"))
  await toast(page).getByRole("button", { name: "Retry" }).click()
  await close(page).click()
  await expect(reconnect(page)).toBeEnabled()
  await expect(toast(page)).toHaveCount(0)
  await reconnect(page).click()
  await connect(page).click()
  await expect(balance(page)).toHaveText("1.0000 SOL")
})

test("approving after Retry inside the Privy modal continues Gacha on the same press", async ({
  page,
}) => {
  const { control, requests } = await setup(page, [linked(other), linked(buyer)])
  await signIn(page)
  await page.goto("/?lang=en")
  await page.evaluate(() => sessionStorage.setItem("wallet-connect-mode", "cancel"))
  await draw(page).click()
  await connect(page).click()
  const retry = page.getByRole("button", { name: "Retry test wallet" })
  await expect(retry).toBeVisible()
  await expect(action(page)).toHaveAttribute("data-purchase-step", "wallet")
  await expect(draw(page)).toHaveText("Draw now")
  await expect(toast(page)).toHaveCount(0)
  expect(control.asked.quote).toBeUndefined()
  expect(requests.signatures).toBe(0)
  await page.evaluate(() => sessionStorage.removeItem("wallet-connect-mode"))
  await retry.click()
  await expect.poll(() => requests.signatures).toBe(1)
  expect(control.asked.quote).toBe(1)
  expect(control.asked.sendTransaction).toBeUndefined()
})

test("closing the Privy modal after a refusal allows another draw", async ({ page }) => {
  const { control, requests } = await setup(page, [linked(other), linked(buyer)])
  await signIn(page)
  await page.goto("/?lang=en")
  await page.evaluate(() => sessionStorage.setItem("wallet-connect-mode", "cancel"))
  await draw(page).click()
  await connect(page).click()
  await expect(page.getByRole("button", { name: "Retry test wallet" })).toBeVisible()
  await close(page).click()
  await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
  await expect(spoken(page)).toHaveText("Wallet not connected. Nothing was sent.")
  await expect(toast(page)).toHaveCount(0)
  expect(control.asked.quote).toBeUndefined()
  await page.evaluate(() => sessionStorage.removeItem("wallet-connect-mode"))
  await draw(page).click()
  await connect(page).click()
  await expect.poll(() => requests.signatures).toBe(1)
  expect(control.asked.sendTransaction).toBeUndefined()
})

test("a late modal approval is used only with a new press and a registered account", async ({
  page,
}) => {
  const { control, requests } = await setup(page, [linked(other), linked(buyer)])
  let accountAtQuote: string | null = null
  await page.route("**/api/gacha/quote", async (route) => {
    accountAtQuote = await remembered(page)
    await route.fallback()
  })
  await signIn(page)
  await page.goto("/?lang=en")
  await page.evaluate(() => sessionStorage.setItem("wallet-connect-mode", "late"))
  for (let attempt = 0; attempt < 2; attempt++) {
    await draw(page).click()
    await connect(page).click()
    await expect.poll(() => requests.connects).toBe(2 + attempt)
    await close(page).click()
    await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
    await expect(draw(page)).toHaveText("Draw now")
    if (attempt === 1) {
      await draw(page).click()
      await expect(connect(page)).toBeVisible()
    }
    await page.evaluate(() => window.dispatchEvent(new Event("wallet-test-approve")))
    if (attempt === 0) {
      await expect(page.locator("html")).toHaveAttribute("data-wallet-test-connected", address)
      await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
      await expect(draw(page)).toHaveText("Draw now")
      expect(await remembered(page)).toBeNull()
      expect(control.asked.quote).toBeUndefined()
      expect(requests.signatures).toBe(0)
    }
  }
  await expect.poll(() => requests.signatures).toBe(1)
  expect(await remembered(page)).toBe(address)
  expect(accountAtQuote).toBe(address)
  expect(control.asked.quote).toBe(1)
  expect(control.asked.sendTransaction).toBeUndefined()
  await close(page).click()
  await account(page).click()
  await expect(page.locator("#menu-account")).toContainText(short(address))
})

for (const path of ["/profile?lang=en", "/?lang=en"]) {
  test(`an approved account without a signer is not remembered on ${path}`, async ({ page }) => {
    const { control, requests } = await setup(page, [linked(other), linked(buyer)])
    await signIn(page)
    await page.goto(path)
    const inProfile = path.startsWith("/profile")
    await page.evaluate(() => sessionStorage.setItem("wallet-connect-mode", "no-signer"))
    await page.clock.install()
    await (inProfile ? reconnect(page) : draw(page)).click()
    await connect(page).click()
    await expect(connect(page)).toHaveCount(0)
    await page.clock.fastForward(11_000)
    await expect(toast(page)).toContainText("Couldn’t connect your wallet.")
    expect(await remembered(page)).toBeNull()
    expect(requests.signatures).toBe(0)
    expect(control.asked.quote).toBeUndefined()
    if (inProfile) await expect(balance(page)).toHaveCount(0)
    else {
      await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
      await expect(draw(page)).toHaveText("Draw now")
    }
    await page.evaluate(() => sessionStorage.removeItem("wallet-connect-mode"))
    await toast(page).getByRole("button", { name: "Retry" }).click()
    await connect(page).click()
    if (inProfile) await expect(balance(page)).toHaveText("1.0000 SOL")
    else await expect.poll(() => requests.signatures).toBe(1)
    expect(await remembered(page)).toBe(address)
    expect(control.asked.sendTransaction).toBeUndefined()
  })
}
