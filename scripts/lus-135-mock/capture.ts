import { parseArgs } from "node:util"

// LUS-135 evidence: signs in with a read-only Wallet Standard wallet (`?signer=injected`, the e2e path, never
// Privy), serves fixed balance, coins and pulls, and screenshots Profile, the copy feedback and the Add SOL sheet.
// bun run ./scripts/lus-135-mock/capture.ts --base <url> --out <dir> [--lang ja] [--states] [--widths 360,320]
import { chromium, type Browser, type Page } from "@playwright/test"

const { values } = parseArgs({
  options: {
    base: { type: "string" },
    out: { type: "string" },
    lang: { type: "string", default: "ja" },
    states: { type: "boolean", default: false },
    widths: { type: "string" },
  },
})
if (!values.base || !values.out) throw new Error("--base and --out are required")
const base = values.base.replace(/\/$/, "")
const out = values.out
const lang = values.lang!

const wallet = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU"
const lamports = 421_500_000
const coins = [3, 18, 27, 41, 56, 72]
const widths = values.widths
  ? values.widths.split(",").map((w) => ({ name: `w${w}`, width: Number(w), height: 740 }))
  : [
      { name: "pc", width: 1440, height: 1000 },
      { name: "sp", width: 390, height: 844 },
    ]

type Options = { address?: string; balance?: number; holdData?: boolean; failCopy?: boolean }

async function signedIn(browser: Browser, width: number, height: number, options: Options = {}) {
  const address = options.address ?? wallet
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 2,
    hasTouch: width < 640,
    isMobile: width < 640,
  })
  const page = await context.newPage()
  await page.addInitScript(
    ({ address, failCopy }) => {
      const account = { address, chains: ["solana:devnet"] }
      const wallet = {
        version: "1.0.0",
        name: "Read-only capture wallet",
        icon: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>",
        chains: ["solana:devnet"],
        accounts: [],
        features: {
          "standard:connect": { version: "1.0.0", connect: async () => ({ accounts: [account] }) },
          "solana:signTransaction": {
            version: "1.0.0",
            signTransaction: () => {
              throw new Error("Read-only wallet")
            },
          },
        },
      }
      const register = (api: { register: (w: unknown) => void }) => api.register(wallet)
      window.addEventListener("wallet-standard:app-ready", (event) =>
        register((event as CustomEvent).detail),
      )
      window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: register }))
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: async (text: string) => {
            if (failCopy) throw new Error("denied")
            sessionStorage.setItem("capture-copy", text)
          },
        },
      })
      localStorage.setItem(
        `luster-v3:capture:${address}`,
        JSON.stringify({
          draws: [
            { serial: 27, at: Date.now() - 3_600_000, settleSig: "5".repeat(88) },
            { serial: 41, at: Date.now() - 86_400_000, settleSig: "4".repeat(88) },
          ],
        }),
      )
    },
    { address, failCopy: !!options.failCopy },
  )
  const hold = Promise.withResolvers<void>()
  await page.route("**/*", async (route) => {
    const request = route.request()
    if (request.method() === "POST" && request.postData()?.includes('"getBalance"')) {
      if (options.holdData) await hold.promise
      return route.fulfill({
        json: { jsonrpc: "2.0", id: 1, result: { value: options.balance ?? lamports } },
      })
    }
    const url = new URL(request.url())
    if (url.pathname === "/api/v3/inventory" && url.searchParams.get("owner")) {
      if (options.holdData) await hold.promise
      return route.fulfill({
        json: {
          index: {},
          items: coins.map((serial) => ({ serial, minted: true })),
          page: 1,
          pages: 1,
          total: coins.length,
        },
      })
    }
    return route.fallback()
  })
  await page.goto(`${base}/profile?lang=${lang}&signer=injected`)
  await page.locator(".account .sign-in").click()
  await page.locator(".account-trigger").waitFor()
  if (!options.holdData) {
    await page.locator("#p-coins .prizes button").first().waitFor()
    await page.waitForFunction(() => !document.querySelector("#p-wallet .sk"))
    await page.waitForLoadState("networkidle")
    await page.waitForTimeout(400)
  }
  return { page, release: hold.resolve }
}

const shot = (page: Page, name: string, fullPage = false) =>
  page.screenshot({ path: `${out}/${name}.png`, fullPage, animations: "disabled" })

const browser = await chromium.launch()
try {
  for (const { name, width, height } of widths) {
    const { page } = await signedIn(browser, width, height)
    await shot(page, `profile-${name}`)
    await shot(page, `profile-${name}-full`, true)

    const copy = page
      .locator("#p-wallet button", { hasText: /^(Copy|コピー)$/ })
      .or(page.locator("#p-wallet .copy-button"))
    if (await copy.count()) {
      await copy.first().focus()
      await page.keyboard.press("Enter")
      await page.waitForTimeout(300)
      await shot(page, `copied-${name}`)
    }
    await page.context().close()

    const sheet = await signedIn(browser, width, height)
    await sheet.page.locator(".account-trigger").click()
    await sheet.page.waitForTimeout(450)
    await shot(sheet.page, `account-menu-${name}`)
    await sheet.page.keyboard.press("Escape")
    await sheet.page.waitForTimeout(450)
    // The current build opens Add SOL from the account menu, the mock from Profile's first wallet action.
    const add = sheet.page.locator("#p-wallet .wallet-actions button").first()
    if (await add.count()) await add.click()
    else {
      await sheet.page.locator(".account-trigger").click()
      await sheet.page.locator("#account-menu [role=menuitem][aria-describedby]").click()
    }
    const depositCopy = sheet.page
      .locator("dialog[open] .deposit-copy, dialog[open] .copy-button")
      .first()
    await depositCopy.waitFor()
    await sheet.page.waitForTimeout(600)
    await shot(sheet.page, `deposit-${name}`)
    await depositCopy.click()
    await sheet.page.waitForTimeout(400)
    await shot(sheet.page, `deposit-copied-${name}`)
    await sheet.page.context().close()
  }

  if (values.states) {
    for (const { name, width, height } of widths) {
      const loading = await signedIn(browser, width, height, { holdData: true })
      await loading.page.waitForTimeout(500)
      await shot(loading.page, `state-loading-${name}`)
      const boxes = (page: Page) =>
        page.$$eval("#p-wallet, #p-wallet .wallet-actions > *", (nodes) =>
          nodes.map((node) => {
            const { x, y, width, height } = node.getBoundingClientRect()
            return { x, y, width, height, filled: node.classList.contains("btn-primary") }
          }),
        )
      const before = await boxes(loading.page)
      loading.release()
      await loading.page.locator("#p-coins .prizes button").first().waitFor()
      await loading.page.waitForTimeout(500)
      const after = await boxes(loading.page)
      console.log(JSON.stringify({ width, before, after }))
      await loading.page.context().close()

      const huge = await signedIn(browser, width, height, { balance: Number.MAX_SAFE_INTEGER })
      await shot(huge.page, `state-huge-balance-${name}`)
      await huge.page.context().close()

      const empty = await signedIn(browser, width, height, { balance: 0 })
      await shot(empty.page, `state-zero-balance-${name}`)
      await empty.page.context().close()

      const failed = await signedIn(browser, width, height, { failCopy: true })
      await failed.page.locator("#p-wallet .copy-button").click()
      await failed.page.waitForTimeout(300)
      await shot(failed.page, `state-copy-failed-${name}`)
      await failed.page.context().close()
    }
  }
} finally {
  await browser.close()
}
