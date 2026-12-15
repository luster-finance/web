import { readFileSync, writeFileSync } from "node:fs"

import { type Page, expect, test } from "@playwright/test"
import { Keypair } from "@solana/web3.js"

import { injectWallet } from "./wallet.ts"

// Buys one paid ticket on Solana Devnet through the token ticket on Market (/?pay=1, where /pay redirects) with a test-only key, then checks the NFT on chain.
//   PAY_KEYPAIR=<test-only key json with Devnet SOL> [PAY_TOKEN=sol|usdc] bunx playwright test pay.devnet --project=desktop-chromium
// Runs against `bun run dev` (or BASE_URL) whose .env points at the Devnet draw_paid program. It spends one paid coin.
test.skip(!process.env.PAY_KEYPAIR!, "set PAY_KEYPAIR to buy a ticket on Devnet")
const token = process.env.PAY_TOKEN ?? "sol"
const shot = (page: Page, name: string) =>
  page.screenshot({
    path: `shots/pay-${token}-${test.info().project.name}-${name}.png`,
    fullPage: true,
  })

test("pays a yen ticket with a Solana token and receives the NFT", async ({ page }) => {
  test.setTimeout(240_000)
  const key = Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(readFileSync(process.env.PAY_KEYPAIR!, "utf8"))),
  )
  await injectWallet(page, key)
  await page.goto("/?pay=1")
  const quote = page.getByRole("region", { name: "Quote" })
  if (token !== "sol") await page.locator(`input[value=${token}]`).check({ force: true })
  await expect(quote).toContainText(token.toUpperCase())
  await expect(page.locator(".stock b")).toHaveText(/\d+/)
  const before = Number(await page.locator(".stock b").textContent())
  await shot(page, "01-quote")
  await page.getByRole("button", { name: "Connect wallet" }).click()
  await page.getByRole("button", { name: /and draw|Retry the same draw/ }).click()
  await page
    .getByRole("dialog", { name: "Open your pack" })
    .getByRole("button", { name: "Skip" })
    .click({ timeout: 120_000 })
  const opened = page.getByRole("dialog", { name: "Your coin" })
  await expect(opened.getByRole("heading")).toContainText(/Luster Demo Coin V2 Paid #\d\d/)
  await opened.getByRole("button", { name: "Close" }).click()
  const result = page.getByRole("region", { name: "Draw result" })
  await expect(result).toBeVisible({ timeout: 180_000 })
  await expect(result).toContainText(/Luster Demo Coin V2 Paid #\d\d/)
  await expect(page.getByRole("status")).toContainText("Payment and draw confirmed")
  await expect(page.locator(".stock b")).toHaveText(String(before - 1))
  // The history sits in a collapsed disclosure of the payment sheet.
  await page.getByText("Your paid draws").click()
  await expect(page.locator("#mine li").first()).toBeVisible()
  // History and stock reload after the draw and re-render the card; wait for them to settle first.
  const serial = (await result.locator("h3").innerText()).match(/#\d\d/)![0]
  await expect(page.locator("#mine")).toContainText(serial, { timeout: 60_000 })
  await page.waitForLoadState("networkidle")
  await shot(page, "02-result")
  const tx = await result.getByRole("link", { name: /on Explorer/ }).getAttribute("href")
  const nft = await result.getByRole("link", { name: /…/ }).first().getAttribute("href")
  writeFileSync(
    `shots/pay-${token}-result.json`,
    JSON.stringify({ tx, nft, text: await result.innerText() }, null, 2),
  )
  console.log("paid draw", tx)
})
