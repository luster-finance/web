import { readFileSync, writeFileSync } from "node:fs"

import { type Page, expect, test } from "@playwright/test"
import { Keypair } from "@solana/web3.js"

import { injectWallet } from "./wallet.ts"

// Live check of a deployed site: BASE_URL=https://testnet.luster.finance [LIVE_CLUSTER=testnet] LIVE_KEYPAIR=<test-only key json>.
// The bare URL is Devnet; LIVE_CLUSTER=testnet opens ?cluster=testnet.
// LIVE_DRAW=1 spends one coin of the shared demo inventory, so only the desktop project draws.
const cluster = process.env.LIVE_CLUSTER ?? "devnet"
const query = cluster === "testnet" ? "?cluster=testnet" : ""
test.skip(!process.env.BASE_URL, "set BASE_URL to run the live suite")
const shot = (page: Page, name: string) =>
  page.screenshot({
    path: `shots/live-${cluster}-${test.info().project.name}-${name}.png`,
    fullPage: true,
  })

test("the deployed gacha reads the on-chain inventory", async ({ page }) => {
  await page.goto("/shop" + query)
  await expect(page.locator(".network")).toHaveText(cluster === "devnet" ? "DEVNET" : "TESTNET")
  await expect(page.locator(".figure, .count.muted").first()).toBeVisible()
  await expect(page.locator("#machine")).not.toContainText("Loading")
  if (cluster === "testnet") await expect(page.locator("#machine")).toContainText("not set up")
  await shot(page, "home")
  await page.goto("/demo" + query)
  await expect(page.locator("#ledger")).not.toContainText("Loading")
  await expect(page.locator("#ledger .sigs li, #ledger > p.muted").first()).toBeVisible()
  await shot(page, "record")
  for (const link of await page.locator("#ledger a").all())
    await expect(link).toHaveAttribute("href", new RegExp(`\\?cluster=${cluster}$`))
  await page.goto("/shop/owl" + query)
  await expect(page.locator("#coin-left")).not.toHaveText("Loading the count…")
  await expect(page.getByRole("link", { name: "Draw for free" })).toHaveAttribute(
    "href",
    "/shop" + query,
  )
  await shot(page, "coin")
})

test("old ?cluster=devnet links still open Devnet", async ({ page }) => {
  test.skip(cluster !== "devnet")
  await page.goto("/shop?cluster=devnet")
  await expect(page.locator(".network")).toHaveText("DEVNET")
  await expect(page.locator("#machine")).not.toContainText("Loading")
  await expect(page.locator(".count .eyebrow")).toContainText("DEMO V2")
})

test("a real wallet draw lands on chain", async ({ page }, info) => {
  test.skip(
    process.env.LIVE_DRAW !== "1" || info.project.name !== "desktop-chromium",
    "set LIVE_DRAW=1 to spend one coin",
  )
  const key = Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(readFileSync(process.env.LIVE_KEYPAIR!, "utf8"))),
  )
  await injectWallet(page, key)
  await page.goto("/shop" + query)
  await page.getByRole("button", { name: "Connect wallet" }).click()
  await page.getByRole("button", { name: /Draw once for free|Draw again/ }).click()
  const result = page.getByRole("region", { name: "Draw result" })
  await expect(result).toBeVisible({ timeout: 90_000 })
  const href = await result.getByRole("link").getAttribute("href")
  expect(href).toMatch(new RegExp(`\\?cluster=${cluster}$`))
  await expect(page.locator("#mine li").first()).toBeVisible()
  writeFileSync(`shots/live-${cluster}-draw.txt`, `${await result.innerText()}\n${href}\n`)
  await shot(page, "draw")
})
