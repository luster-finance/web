// The built site with a wallet, a chain and a quote service the test controls. The page, the SDK and the saved
// record are the real ones, so this follows a purchase the way a buyer does.
import { expect, test, type Page } from "@playwright/test"

import { clusters } from "../src/clusters"
import { decodeQuote } from "../src/contracts/idl/sdk/payments.mts"
import { balanceForDraw } from "../src/edition/draw-balance"
import { drawPrice } from "../src/gacha/draw-price"
import { aboutSol, sol } from "../src/gacha/purchase-view"
import { testChain } from "../tests/purchase-fixture"
import { injectWallet } from "./wallet"

const price = drawPrice()!
const RENT_PER_BYTE = 2_575

/** Serves the chain as JSON-RPC and the draw API to one browser context. */
async function serve(page: Page, chain = testChain()) {
  await chain.ready()
  const signed: Uint8Array[] = []
  const control = {
    intake: "open" as "open" | "stopped" | "unavailable",
    /** Fails every read of the chain, as a busy public RPC does. */
    unreadable: false,
    decline: false,
    balance: 1_000_000_000,
    quoted: [] as bigint[],
  }
  await injectWallet(page, chain.wallet, {
    beforeSign(bytes) {
      if (control.decline) throw new Error("User rejected the request.")
      signed.push(bytes)
    },
  })
  const { rpc } = chain
  const account = (value: Awaited<ReturnType<typeof rpc.getAccountInfo>>) =>
    value && {
      owner: value.owner.toBase58(),
      data: [value.data.toString("base64"), "base64"],
      executable: false,
      lamports: 1,
      rentEpoch: 0,
      space: value.data.length,
    }
  const key = (address: string) => ({ toBase58: () => address }) as never
  const context = () => ({ slot: chain.slot() })
  const methods: Record<string, (params: never[]) => unknown> = {
    getGenesisHash: () => rpc.getGenesisHash(),
    getBalance: () => ({ context: context(), value: control.balance }),
    getMinimumBalanceForRentExemption: ([size]) => (Number(size) + 128) * RENT_PER_BYTE,
    getLatestBlockhash: async () => ({
      context: context(),
      value: await rpc.getLatestBlockhash(),
    }),
    getEpochInfo: async () => ({
      ...(await rpc.getEpochInfo()),
      epoch: 1,
      slotIndex: 1,
      slotsInEpoch: 432_000,
    }),
    getAccountInfo: async ([address]) => ({
      context: context(),
      value: account(await rpc.getAccountInfo(key(address))),
    }),
    getMultipleAccounts: async ([addresses]) => ({
      context: context(),
      value: await Promise.all(
        (addresses as string[]).map(async (address) =>
          account(await rpc.getAccountInfo(key(address))),
        ),
      ),
    }),
    getSignatureStatuses: async ([signatures]) => ({
      context: context(),
      value: (await rpc.getSignatureStatuses(signatures)).value.map(
        (status) => status && { ...status, confirmations: null },
      ),
    }),
    getSignaturesForAddress: async ([address, options]) =>
      (await rpc.getSignaturesForAddress(key(address), options ?? {})).map((entry) => ({
        ...entry,
        memo: null,
        blockTime: 1,
      })),
    getTransaction: ([signature]) => chain.transaction(signature),
    sendTransaction: ([raw]) => rpc.sendRawTransaction(Buffer.from(raw, "base64")),
  }
  await page.route(clusters.devnet.rpc + "**", async (route) => {
    const { id, method, params } = route.request().postDataJSON()
    if (control.unreadable && method !== "getBalance")
      return route.fulfill({ status: 429, body: "Too many requests" })
    if (!Object.hasOwn(methods, method)) throw new Error(`The chain has no ${method}`)
    try {
      const result = await methods[method]!(params ?? [])
      await route.fulfill({ json: { jsonrpc: "2.0", id, result } })
    } catch (error) {
      if (error instanceof TypeError) return route.abort()
      const { message, logs } = error as { message: string; logs?: string[] }
      await route.fulfill({
        json: { jsonrpc: "2.0", id, error: { code: -32002, message, data: { err: {}, logs } } },
      })
    }
  })
  await page.route("**/api/gacha/status", (route) =>
    route.fulfill({
      status: control.intake === "unavailable" ? 503 : 200,
      json: { state: control.intake },
    }),
  )
  await page.route("**/api/gacha/quote", async (route) => {
    if (control.intake !== "open")
      return route.fulfill({ status: 503, json: { state: control.intake } })
    const { requestId } = route.request().postDataJSON()
    const quote = await chain.quote({ requestId, price })
    const { amount, expiresAt } = decodeQuote(quote.quote)
    control.quoted.push(amount)
    await route.fulfill({
      json: {
        state: "signed",
        serverTime: quote.serverTime,
        expiresAt: Number(expiresAt),
        amount: String(amount),
        quote: Buffer.from(quote.quote).toString("base64"),
        signature: Buffer.from(quote.signature).toString("base64"),
        signer: quote.quoteSigner.toBase58(),
      },
    })
  })
  return { chain, signed, control }
}

const action = (page: Page) => page.locator("#m-action")
const button = (page: Page) => action(page).getByRole("button")
const description = (page: Page) => action(page).locator(".status")

async function connect(page: Page) {
  await page.goto("/?lang=en&signer=injected")
  await page.locator(".account button").click()
  await expect(page.locator(".account-trigger")).toBeVisible()
  await expect(action(page).locator(".network-cost .sk")).toHaveCount(0)
}

test("one approval buys one coin, for the price on the page", async ({ page }) => {
  const { chain, signed, control } = await serve(page)
  await connect(page)
  await expect(page.locator("#m-price")).toHaveText(sol(price))
  await expect(action(page).locator(".network-cost dd")).toHaveText(
    aboutSol((381 + 505 + 2 * 128) * RENT_PER_BYTE + 10_000),
  )
  await button(page).click()
  await expect(button(page)).toHaveText("Drawing your coin…")
  expect(control.quoted).toEqual([BigInt(price)])
  expect(signed).toHaveLength(1)
  expect(chain.calls.sent).toBe(1)

  // The buyer leaves while the draw runs. The next visit follows the same purchase.
  await page.reload()
  await page.locator(".account button").click()
  await expect(button(page)).toHaveText("Drawing your coin…")
  await chain.settle()
  await page
    .getByRole("dialog", { name: "Open your pack" })
    .getByRole("button", { name: "Skip" })
    .click()
  const result = page.getByRole("dialog").filter({ has: page.locator(".result-card") })
  await result.getByText("Proof", { exact: true }).click()
  await expect(result.locator(".draw-checks .ok").first()).toHaveText(
    /Draw calculation verified with Luster’s proof/,
  )
  await expect(result).toContainText("1/100")
  expect(signed).toHaveLength(1)
  await page.keyboard.press("Escape")
  await page.goto("/profile?lang=en&signer=injected")
  await page.locator(".account button").click()
  await page.getByText("Pulls", { exact: true }).click()
  await expect(page.locator("#p-pulls .rows li")).toHaveCount(1)
})

test("a purchase that is not completed returns what it paid", async ({ page }) => {
  const { chain, signed } = await serve(page)
  await connect(page)
  await button(page).click()
  await expect(button(page)).toHaveText("Drawing your coin…")
  chain.pass({ slots: 96 })
  await expect(button(page)).toHaveText("Refunding…")
  await expect(description(page)).toContainText(`Returning ${sol(price)} to you.`)
  await chain.refund()
  await page.waitForTimeout(3_000)
  await expect(button(page)).toHaveText("Refunding…")
  await chain.claim()
  await expect(description(page)).toContainText(`${sol(price)} was returned to your wallet.`)
  await expect(button(page)).toHaveText("Draw now")
  await expect(page.locator("dialog[open], .result-card")).toHaveCount(0)
  expect(signed).toHaveLength(1)
})

test("nothing opens the wallet while the buyer cannot draw", async ({ page }) => {
  const { chain, signed, control } = await serve(page)
  await connect(page)
  control.intake = "stopped"
  await button(page).click()
  await expect(button(page)).toHaveText("Not open now")
  control.intake = "open"
  await expect(button(page)).toHaveText("Draw now")
  await chain.set({ busy: true })
  await button(page).click()
  await expect(button(page)).toHaveText("Someone is drawing")
  await chain.set({ busy: false })
  await expect(button(page)).toHaveText("Draw now")
  control.unreadable = true
  await button(page).click()
  await expect(button(page)).toHaveText("Check again")
  control.unreadable = false
  await button(page).click()
  await expect(button(page)).toHaveText("Draw now")
  expect(signed).toHaveLength(0)
  expect(control.quoted).toHaveLength(0)
})

test("a declined signature and a refusal both leave the draw to the buyer", async ({ page }) => {
  const { chain, signed, control } = await serve(page)
  await connect(page)
  control.decline = true
  await button(page).click()
  await expect(description(page)).toHaveText("Signature cancelled. Nothing was sent.")
  expect(chain.calls.sent).toBe(0)
  control.decline = false
  chain.network.send = 7005
  await button(page).click()
  await expect(description(page)).toHaveText("You can draw now. No payment was made earlier.")
  await page.waitForTimeout(1_000)
  expect(signed).toHaveLength(1)
})

test("another wallet never sees or continues this wallet's purchase", async ({ page }) => {
  const { signed } = await serve(page)
  await connect(page)
  await button(page).click()
  await expect(button(page)).toHaveText("Drawing your coin…")
  await page.locator(".account-trigger").click()
  await page.getByRole("menuitem", { name: "Sign out" }).click()
  await expect(button(page)).toHaveText("Draw now")
  await expect(description(page)).not.toContainText("Purchase confirmed")
  await page.locator(".account button").click()
  await expect(button(page)).toHaveText("Drawing your coin…")
  expect(signed).toHaveLength(1)
})

test("signing in reads the pool again before anything else", async ({ page }) => {
  const { chain, signed, control } = await serve(page)
  await chain.set({ busy: true })
  await page.goto("/?lang=en&signer=injected")
  // A visitor is not told about other buyers. The press signs in, and the draw then stops at the taken pool.
  await expect(button(page)).toHaveText("Draw now")
  await button(page).click()
  await expect(page.locator(".account-trigger")).toBeVisible()
  await expect(button(page)).toHaveText("Someone is drawing")
  await expect(description(page)).toHaveText("You can draw here when it finishes.")
  expect(signed).toHaveLength(0)
  expect(control.quoted).toHaveLength(0)
})

test("one lamport decides between buying and adding SOL", async ({ page }) => {
  const { signed, control } = await serve(page)
  const cost = (381 + 505 + 2 * 128) * RENT_PER_BYTE + 10_000
  const needed = balanceForDraw(price, { cost, reserve: 128 * RENT_PER_BYTE })
  control.balance = needed - 1
  await connect(page)
  await button(page).click()
  const sheet = page.getByRole("dialog", { name: "Add SOL" })
  await expect(sheet).toContainText(`${sol(needed)} to draw`)
  expect(signed).toHaveLength(0)
  // SOL arrives while the sheet is open. It says so, and the wallet still waits for the buyer.
  control.balance = needed
  await expect(sheet).toContainText("arrived")
  await page.keyboard.press("Escape")
  await expect(sheet).toHaveCount(0)
  await expect(button(page)).toHaveText("Draw now")
  expect(signed).toHaveLength(0)
  await button(page).click()
  await expect(button(page)).toHaveText("Drawing your coin…")
  expect(signed).toHaveLength(1)
})
