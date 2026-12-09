import { type Page, expect, test } from "@playwright/test"

import { drawAddresses } from "../src/contracts/coin-nft.ts"
import { fromHex } from "../src/nft"
import { connection, fund, initialize, newKey } from "./chain.ts"
import { useLocalChain } from "./local-chain.ts"
import { drawNftAs, initializeNft, readDraw, readInventory, transferNft } from "./nft-chain.ts"
import { injectWallet } from "./wallet.ts"

// Demo V2 against a fresh local validator with coin_draw and Metaplex Core (see e2e/run-local.sh). Tests share one inventory in order.
test.describe.configure({ mode: "serial" })
test.skip(!!process.env.BASE_URL, "local validator suite")

const operator = newKey()
const me = newKey()
const rival = newKey()
const friend = newKey()
const shot = (page: Page, name: string) =>
  page.screenshot({ path: `shots/${test.info().project.name}-v2-${name}.png`, fullPage: true })
const storeKey = `luster-coin-nft-v2:devnet:8CtYxApngpo6GBYEQKibzMZg98wnUBNkS4sMqU5TGvh2:${me.publicKey.toBase58()}`
const stored = (page: Page) =>
  page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null"), storeKey)
let firstRequestId: string
const remaining = async () => (await readInventory(connection))!.remaining

test.beforeAll(async () => {
  await fund(operator, me, rival)
  await initialize(operator) // V1 inventory, to show the two series stay apart
})

async function open(page: Page, options: Parameters<typeof injectWallet>[2] = {}, path = "/shop") {
  await useLocalChain(page)
  await injectWallet(page, me, options)
  await page.goto(path)
}
const drawButton = (page: Page) =>
  page.getByRole("button", { name: /Draw once for free|Draw again|Retry the same draw/ })

test("an uninitialized Demo V2 inventory is shown as such and cannot be drawn", async ({
  page,
}) => {
  expect(await readInventory(connection)).toBeNull()
  await open(page)
  await expect(page.getByText("Edition V2 stock is not initialized")).toBeVisible()
  await expect(drawButton(page)).toHaveCount(0)
  await shot(page, "00-uninitialized")
  await initializeNft(operator)
})

test("draws one Core NFT and verifies serial, asset, recipient, owner and metadata", async ({
  page,
}) => {
  const before = await remaining()
  await open(page)
  await expect(page.locator(".figure b")).toHaveText(String(before))
  await expect(page.locator(".network")).toHaveText("DEVNET")
  await expect(page.locator(".intro .eyebrow")).toContainText("EDITION V2")
  await shot(page, "01-before")
  await page.getByRole("button", { name: "Connect wallet" }).click()
  await drawButton(page).click()
  const result = page.getByRole("region", { name: "Draw result" })
  await expect(result).toBeVisible()
  await expect(result).toContainText(/Luster Demo Coin V2 #\d\d/)
  await expect(result).toContainText("Series: Demo V2")
  await expect(page.getByRole("status")).toContainText("is minted and its owner is verified")
  await expect(page.locator(".figure b")).toHaveText(String(before - 1))
  await expect(page.locator("#mine li")).toHaveCount(1)
  const store = await stored(page)
  expect(store.intent).toBeUndefined()
  const [requestId] = Object.keys(store.draws)
  firstRequestId = requestId
  const drawn = await readDraw(connection, me.publicKey, fromHex(requestId))
  if (!drawn) throw new Error("Draw receipt missing")
  expect(drawn.owner).toBe(me.publicKey.toBase58())
  expect(drawn.asset).toBe(drawAddresses(me.publicKey, fromHex(requestId)).asset.toBase58())
  await expect(result).toContainText(drawn.name)
  await shot(page, "02-result")
})

test("after a wallet rejection, the retry reuses the same request ID and mints once", async ({
  page,
}) => {
  let rejected = false
  await open(page, {
    beforeSign: async () => {
      if (!rejected) {
        rejected = true
        throw new Error("User rejected the request.")
      }
    },
  })
  await page.getByRole("button", { name: "Connect wallet" }).click()
  const before = await remaining()
  await drawButton(page).click()
  await expect(page.getByRole("status")).toContainText("cancelled the signature")
  const { intent } = await stored(page)
  expect(intent.requestId).toHaveLength(32)
  await expect(page.getByRole("button", { name: "Retry the same draw" })).toBeVisible()
  await shot(page, "03-rejected")
  await page.getByRole("button", { name: "Retry the same draw" }).click()
  await expect(page.getByRole("region", { name: "Draw result" })).toBeVisible()
  const after = await stored(page)
  expect(after.intent).toBeUndefined()
  expect(after.draws[intent.requestId].sig).toBeTruthy()
  expect(await remaining()).toBe(before - 1)
})

test("a draw whose send response is lost is still confirmed under its request ID", async ({
  page,
}) => {
  await open(page)
  let dropped = false
  await page.route(/api\.devnet\.solana\.com/, async (route) => {
    const body = route.request().postDataJSON()
    if (dropped || body?.method !== "sendTransaction") return route.fallback()
    dropped = true
    await fetch("http://127.0.0.1:18899", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
    await route.abort("connectionreset")
  })
  await page.getByRole("button", { name: "Connect wallet" }).click()
  const before = await remaining()
  await drawButton(page).click()
  await expect(page.getByRole("region", { name: "Draw result" })).toBeVisible()
  expect(dropped).toBe(true)
  expect(await remaining()).toBe(before - 1)
  expect((await stored(page)).intent).toBeUndefined()
})

test("replaying a finished request ID shows the existing NFT and mints nothing", async ({
  page,
}) => {
  // As if a reload happened after the NFT was minted but before the page recorded it.
  await page.addInitScript(
    ([key, value]) => {
      if (!sessionStorage.getItem("seeded")) {
        sessionStorage.setItem("seeded", "1")
        localStorage.setItem(key, JSON.stringify(value))
      }
    },
    [storeKey, { draws: {}, intent: { requestId: firstRequestId, at: 0 } }] as const,
  )
  const before = await remaining()
  await open(page)
  await page.getByRole("button", { name: "Connect wallet" }).click()
  await expect(page.getByRole("region", { name: "Draw result" })).toBeVisible()
  await expect(page.locator("#mine li")).toHaveCount(3)
  expect(await remaining()).toBe(before)
  const store = await stored(page)
  expect(store.intent).toBeUndefined()
  expect(Object.keys(store.draws)).toEqual([firstRequestId])
})

test("a transferred NFT keeps its original recipient and shows the current owner", async ({
  page,
}) => {
  await transferNft(
    me,
    drawAddresses(me.publicKey, fromHex(firstRequestId)).asset,
    friend.publicKey,
  )
  const drawn = await readDraw(connection, me.publicKey, fromHex(firstRequestId))
  if (!drawn) throw new Error("Draw receipt missing")
  expect(drawn.recipient).toBe(me.publicKey.toBase58())
  expect(drawn.owner).toBe(friend.publicKey.toBase58())
  await open(page)
  await page.getByRole("button", { name: "Connect wallet" }).click()
  await expect(page.locator("#mine li", { hasText: "Transferred" })).toHaveCount(1)
  await shot(page, "04-transferred")
})

test("the V1 inventory and history stay separate from Demo V2", async ({ page }) => {
  await open(page, undefined, "/shop?series=v1")
  await expect(page.locator(".intro .eyebrow")).toContainText("EDITION V1")
  await expect(page.locator(".count .eyebrow")).not.toContainText("DEMO V2")
  await page.getByRole("button", { name: "Connect wallet" }).click()
  await expect(page.getByText("No coins drawn yet.")).toBeVisible()
  await shot(page, "05-v1-separate")
})

test("the last NFT going to someone else during signing ends in sold out without minting", async ({
  page,
}) => {
  await drawNftAs(rival, (await remaining()) - 1)
  let raced = false
  await open(page, {
    beforeSign: async () => {
      if (!raced) {
        raced = true
        await drawNftAs(rival)
      }
    },
  })
  await expect(page.locator(".figure b")).toHaveText("1")
  await page.getByRole("button", { name: "Connect wallet" }).click()
  await drawButton(page).click()
  await expect(page.getByRole("status")).toContainText("sold out")
  await expect(page.getByRole("button", { name: "Sold out" })).toBeDisabled()
  expect((await stored(page)).intent).toBeUndefined()
  expect(await remaining()).toBe(0)
  await expect(page.locator("#mine li")).toHaveCount(3)
  await shot(page, "06-soldout")
})

test("the issue record verifies all 32 NFTs and lists the transactions", async ({ page }) => {
  await useLocalChain(page)
  await page.goto("/demo?series=v2")
  await expect(page.locator("#ledger .draws li")).toHaveCount(32)
  await expect(page.locator("#ledger .draws li", { hasText: "Could not verify" })).toHaveCount(0)
  await expect(page.locator("#ledger .draws li", { hasText: "Transferred" })).toHaveCount(1)
  await expect(page.locator("#ledger .sigs li").first()).toContainText("Succeeded")
  await shot(page, "07-record")
})

test("a coin page shows the Demo V2 count for that design", async ({ page }) => {
  await useLocalChain(page)
  await page.goto("/shop/owl?series=v2")
  await expect(page.locator("#coin-left")).toHaveText("All 11 drawn in Edition V2 (sold out)")
  await expect(page.locator("a.back")).toHaveAttribute("href", "/shop")
})
