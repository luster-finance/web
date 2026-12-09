import { type Page, expect, test } from "@playwright/test"

import { drawAs, fund, initialize, inventory, newKey } from "./chain.ts"
import { useLocalChain } from "./local-chain.ts"
import { injectWallet } from "./wallet.ts"

// Runs against a fresh local validator per project (see e2e/run-local.sh); the tests share one inventory in order.
test.describe.configure({ mode: "serial" })
test.skip(!!process.env.BASE_URL, "local validator suite")

const operator = newKey()
const me = newKey()
const rival = newKey()
const shot = (page: Page, name: string) =>
  page.screenshot({ path: `shots/${test.info().project.name}-${name}.png`, fullPage: true })

test.beforeAll(async () => {
  await fund(operator, me, rival)
  await initialize(operator)
})

async function open(page: Page, options: Parameters<typeof injectWallet>[2] = {}) {
  await useLocalChain(page)
  await injectWallet(page, me, options)
  await page.goto("/shop?series=v1")
  await expect(page.getByText(` of 32 left`)).toBeVisible()
}

test("shows the candidates and remaining count, then draws one whole coin into the history", async ({
  page,
}) => {
  const before = await inventory()
  await open(page)
  await expect(page.locator(".figure b")).toHaveText(String(before.remaining))
  await expect(page.locator("#lineup .card")).toHaveCount(3)
  await shot(page, "01-before")
  await page.getByRole("button", { name: "Connect wallet" }).click()
  await page.getByRole("button", { name: "Draw once for free" }).click()
  const result = page.getByRole("region", { name: "Draw result" })
  await expect(result).toBeVisible()
  await expect(result).toContainText(/LUS-DEMO-0\d\d/)
  await expect(page.locator(".figure b")).toHaveText(String(before.remaining - 1))
  await expect(page.locator("#mine li")).toHaveCount(1)
  await expect(page.locator(".network")).toHaveText("DEVNET")
  await expect(result.getByRole("link")).toHaveAttribute("href", /\?cluster=devnet$/)
  const after = await inventory()
  const mine = after.assignments.filter((a) => a.recipient === me.publicKey.toBase58())
  expect(mine).toHaveLength(1)
  await expect(result).toContainText(`DRAW No.${mine[0].draw}`)
  await shot(page, "02-result")
})

test("a draw that loses the race is cancelled on chain and can be retried", async ({ page }) => {
  let raced = false
  await open(page, {
    beforeSign: async () => {
      if (!raced) {
        raced = true
        await drawAs(rival)
      }
    },
  })
  await page.getByRole("button", { name: "Connect wallet" }).click()
  await page.getByRole("button", { name: /Draw once for free|Draw again/ }).click()
  await expect(page.getByRole("status")).toContainText("Someone drew first")
  await shot(page, "03-stale")
  const count = (await inventory()).count
  await page.getByRole("button", { name: /Draw once for free|Draw again/ }).click()
  await expect(page.getByRole("region", { name: "Draw result" })).toBeVisible()
  expect((await inventory()).count).toBe(count + 1)
  await expect(page.locator("#mine li")).toHaveCount(2)
})

test("the last coin going to someone else during signing ends in sold out", async ({ page }) => {
  await drawAs(rival, (await inventory()).remaining - 1)
  let raced = false
  await open(page, {
    beforeSign: async () => {
      if (!raced) {
        raced = true
        await drawAs(rival)
      }
    },
  })
  await expect(page.locator(".figure b")).toHaveText("1")
  await page.getByRole("button", { name: "Connect wallet" }).click()
  await page.getByRole("button", { name: /Draw once for free|Draw again/ }).click()
  await expect(page.getByRole("status")).toContainText("sold out")
  await expect(page.getByRole("button", { name: "Sold out" })).toBeDisabled()
  await expect(page.locator(".left.none")).toHaveCount(3)
  expect((await inventory()).remaining).toBe(0)
  await shot(page, "04-soldout")
})

test("the draw record lists every assignment and its transactions", async ({ page }) => {
  await useLocalChain(page)
  await page.goto("/demo?series=v1")
  await expect(page.locator("#ledger .draws li")).toHaveCount(32)
  await expect(page.locator("#ledger .sigs li").first()).toContainText("Succeeded")
  await shot(page, "05-record")
})

test("a coin page shows how many of that design are left", async ({ page }) => {
  await useLocalChain(page)
  await page.goto("/shop/owl?series=v1")
  await expect(page.locator("#coin-left")).toHaveText("All 11 drawn (sold out)")
  await shot(page, "06-coin")
})
