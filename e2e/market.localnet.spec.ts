import { existsSync, mkdirSync, readFileSync } from "node:fs"
// The marketplace and the live feed, end to end, on a local validator with the real programs and the real
// indexer. It never talks to Devnet. Start the chain and the site first (see README, "Local chain"):
//
//   CONTRACTS_DIR=../contracts bun scripts/localnet.ts
//   CLOUDFLARE_INCLUDE_PROCESS_ENV=true INDEXER_URL=… MARKETPLACE_ENABLED=true MARKETPLACE_PROGRAM_ID=… \
//     INVENTORY_RPC_URLS=… VITE_SOLANA_RPC=… bun run dev --port 5180
//   BASE_URL=http://127.0.0.1:5180 bunx playwright test market.localnet --project=desktop-chromium
//
// The suite reads the run's addresses and test keys from .local/localnet.json and skips without it.
import { createServer, request as forward, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"

import { getCreateCollectionV2InstructionDataSerializer } from "@metaplex-foundation/mpl-core"
import { publicKey } from "@metaplex-foundation/umi"
import { expect, test, type Browser, type Locator, type Page, type Route } from "@playwright/test"
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js"

import { coreProgram, marketplace } from "../src/contracts/marketplace.ts"
import { asset } from "../src/inventory/metadata.ts"
import type { Inventory } from "../src/inventory/types"
import { split } from "../src/market/fees.ts"
import type { ActivityKind, WalletMarket } from "../src/market/types"
import { tokens } from "../src/pay/tokens.ts"
import { decodeAsset } from "../worker/inventory/decode.ts"
import { captureLocalOperation } from "./analytics-capture"
import { loadShifts } from "./shifts.ts"
import { injectWallet } from "./wallet.ts"

const STATE = process.env.LOCALNET_STATE ?? ".local/localnet.json"
test.skip(!existsSync(STATE), "start scripts/localnet.ts first")
test.describe.configure({ mode: "serial" })

interface Wallet {
  address: string
  secretKey: number[]
  serials: number[]
  assets: string[]
}
const state: {
  rpc: string
  marketProgram: string
  collection: string
  treasury: string
  admin: number[]
  feeBps: number
  wallets: { seller: Wallet; buyer: Wallet }
} = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : null
const out = process.env.MARKET_OUT ?? "shots/lus-49"
const SOL = 1_000_000_000n
const pad = (n: number) => String(n).padStart(2, "0")

let connection: Connection
let seller: Keypair, buyer: Keypair
let sellerPage: Page, buyerPage: Page
const owner = async (serial: number) => {
  const wallet = [...state.wallets.seller.serials, ...state.wallets.buyer.serials].indexOf(serial)
  const address = [...state.wallets.seller.assets, ...state.wallets.buyer.assets][wallet]
  const info = await connection.getAccountInfo(new PublicKey(address), "confirmed")
  return decodeAsset(new Uint8Array(info!.data)).owner
}
const balance = (address: string) => connection.getBalance(new PublicKey(address), "confirmed")

async function signedIn(browser: Browser, key: Keypair, path: string) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  const page = await context.newPage()
  await injectWallet(page, key)
  await page.goto(path + (path.includes("?") ? "&" : "?") + "signer=injected")
  await page.getByRole("banner").getByRole("button", { name: "Sign in" }).click()
  await expect(page.getByRole("link", { name: "Your profile" })).toBeVisible()
  return page
}
const coinSheet = (page: Page, serial: number) =>
  page
    .getByRole("dialog")
    .filter({ has: page.getByRole("heading", { name: asset(serial).name }) })
    .first()
const profileTab = (page: Page, name: string) =>
  page.locator(".profile .tabs label").filter({ hasText: name })
const trade = (page: Page, kicker: string) =>
  page.getByRole("dialog", { name: new RegExp("^" + kicker) })
// Opens one coin from Market the way a visitor does: its design's card, then its serial.
async function openCoin(page: Page, serial: number) {
  await page.goto("/?signer=injected")
  await page.getByRole("banner").getByRole("button", { name: "Sign in" }).click()
  await expect(page.getByRole("link", { name: "Your profile" })).toBeVisible()
  await page.locator(`.prize[data-design=${asset(serial).design}]`).click()
  await page.getByRole("button", { name: new RegExp(`^Coin ${pad(serial)}`) }).click()
  const sheet = coinSheet(page, serial)
  await expect(sheet.locator(".coin-actions .sk")).toHaveCount(0)
  return sheet
}

// Chain-side helpers: the admin changes the market's policy, and wallets place orders without the page.
const client = () => marketplace(connection, new PublicKey(state.marketProgram))
const coinAt = (index: number) => ({
  asset: new PublicKey(state.wallets.seller.assets[index]),
  collection: new PublicKey(state.collection),
})
const submit = (signer: Keypair, ...instructions: Parameters<Transaction["add"]>) =>
  sendAndConfirmTransaction(
    connection,
    new Transaction().add(
      ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 }),
      ...instructions,
    ),
    [signer],
    { commitment: "confirmed" },
  )
async function policy(change: { feeBps?: number; paused?: boolean }) {
  const admin = Keypair.fromSecretKey(Uint8Array.from(state.admin))
  await submit(
    admin,
    await client().configure(admin.publicKey, {
      admin: admin.publicKey,
      treasury: new PublicKey(state.treasury),
      feeBps: state.feeBps,
      paused: false,
      paymentMints: [],
      ...change,
    }),
  )
}
/** The validator's clock, which is what the program compares expiries with. */
const chainTime = async () =>
  Number(
    (await connection.getAccountInfo(
      new PublicKey("SysvarC1ock11111111111111111111111111111111"),
    ))!.data.readBigInt64LE(32),
  )
async function profile(page: Page, tab: "Listings" | "Offers") {
  await page.goto("/profile?signer=injected")
  await page.getByRole("banner").getByRole("button", { name: "Sign in" }).click()
  await expect(page.getByRole("link", { name: "Your profile" })).toBeVisible()
  await profileTab(page, tab).click()
}

function receiptSignature(url: URL, rpc: string) {
  expect(url.origin).toBe("https://explorer.solana.com")
  const signature = url.pathname.split("/").at(-1)!
  expect(url.pathname).toBe("/tx/" + signature)
  expect(url.searchParams.get("cluster")).toBe("custom")
  expect(url.searchParams.get("customUrl")).toBe(rpc)
  return signature
}

// Follow the receipt into the validator, then reopen both pages after the indexer has caught up.
async function checkReceipt(
  dialog: Locator,
  signer: Keypair,
  serial: number,
  kind: ActivityKind,
  label: string,
  holder: string,
) {
  const link = dialog.getByRole("link", { name: /View transaction/ })
  await expect(link).toBeVisible()
  const url = new URL((await link.getAttribute("href"))!)
  const signature = receiptSignature(url, state.rpc)
  const tx = await connection.getParsedTransaction(signature, {
    commitment: "confirmed",
    maxSupportedTransactionVersion: 0,
  })
  expect(tx?.meta?.err).toBeNull()
  const { accountKeys, instructions } = tx!.transaction.message
  expect(tx!.transaction.signatures[0]).toBe(signature)
  expect(accountKeys.filter((k) => k.signer).map((k) => k.pubkey.toBase58())).toEqual([
    signer.publicKey.toBase58(),
  ])
  expect(instructions.some((ix) => ix.programId.toBase58() === state.marketProgram)).toBe(true)
  expect(await owner(serial)).toBe(holder)
  const page = await dialog.page().context().newPage()
  try {
    await expect
      .poll(async () => {
        const response = await page.request.get("/api/market/users/" + signer.publicKey)
        const wallet: WalletMarket = await response.json()
        return wallet.activity.find((entry) => entry.signature === signature)
      })
      .toMatchObject({ kind, serial, slot: tx!.slot })

    await page.goto("/?coin=" + serial)
    await page.reload()
    const sheet = coinSheet(page, serial)
    await sheet.getByRole("tab", { name: "Proof" }).click()
    const tile = sheet.locator(".tile").filter({ has: page.getByText("Holder", { exact: true }) })
    await expect(tile.getByRole("link")).toHaveAttribute(
      "href",
      new RegExp("/address/" + holder + "\\?"),
    )
    if (kind === "Sold") {
      await sheet.getByRole("tab", { name: "Activity" }).click()
      await expect(
        sheet
          .getByRole("tabpanel")
          .locator("li")
          .filter({ hasText: "Sold for" })
          .getByRole("link", { name: "Tx" }),
      ).toHaveAttribute("href", url.href)
      await page.screenshot({ path: out + "/sale-history-" + serial + ".png" })
    }
    await injectWallet(page, signer)
    await page.goto("/profile?signer=injected")
    await page.reload()
    await page.getByRole("banner").getByRole("button", { name: "Sign in" }).click()
    await profileTab(page, "Activity").click()
    const row = page
      .locator("#p-trades li")
      .filter({ has: page.locator('a[href="' + url.href + '"]') })
    await expect(row).toContainText(label)
    await expect(row).toContainText(asset(serial).name)
    if (kind === "OfferCancelled") await page.screenshot({ path: out + "/cancel-history.png" })
  } finally {
    await page.close()
  }
  const changes = Object.fromEntries(
    accountKeys.map(({ pubkey }, i) => [
      pubkey.toBase58(),
      tx!.meta!.postBalances[i] - tx!.meta!.preBalances[i],
    ]),
  )
  await test.info().attach(kind + "-" + serial, {
    body: JSON.stringify(
      {
        serial,
        kind,
        signature,
        slot: tx!.slot,
        holder,
        signer: signer.publicKey,
        fee: tx!.meta!.fee,
        changes,
      },
      null,
      2,
    ),
    contentType: "application/json",
  })
  return { fee: tx!.meta!.fee, changes }
}

async function checkEscrowedOffer(dialog: Locator, serial: number, price: number) {
  const receipt = await checkReceipt(
    dialog,
    buyer,
    serial,
    "OfferMade",
    "Offer made",
    seller.publicKey.toBase58(),
  )
  const wallet: WalletMarket = await (
    await buyerPage.request.get("/api/market/users/" + buyer.publicKey)
  ).json()
  const order = wallet.made.find((offer) => offer.serial === serial)!
  expect(order.price).toBe(String(price))
  const account = await connection.getAccountInfo(new PublicKey(order.order))
  expect(account?.owner.toBase58()).toBe(state.marketProgram)
  const rent = await connection.getMinimumBalanceForRentExemption(account!.data.length)
  expect(account!.lamports).toBe(price + rent)
  expect(receipt.changes[order.order]).toBe(price + rent)
  expect(receipt.changes[buyer.publicKey.toBase58()]).toBe(-price - rent - receipt.fee)
  return { address: order.order, rent }
}

async function cancelAndCheckRefund(dialog: Locator, serial: number, escrowed: number) {
  const offers = await (
    await buyerPage.request.get("/api/market/users/" + state.wallets.buyer.address)
  ).json()
  const order = offers.made.find((o: { serial: number }) => o.serial === serial).order
  const refund = await balance(order)
  expect(refund).toBeGreaterThan(200_000_000)
  await dialog.getByRole("button", { name: "Cancel offer and refund" }).click()
  await expect(dialog.getByRole("heading", { name: /Offer cancelled/ })).toBeVisible()
  const url = new URL(
    (await dialog.getByRole("link", { name: /View transaction/ }).getAttribute("href"))!,
  )
  const signature = receiptSignature(url, state.rpc)
  const settled = await connection.getTransaction(signature, {
    commitment: "confirmed",
    maxSupportedTransactionVersion: 0,
  })
  expect(settled?.meta?.err).toBeNull()
  // The 0.2 SOL and the offer account's rent come back; only the network fee is spent.
  expect((await balance(state.wallets.buyer.address)) - escrowed).toBe(refund - settled!.meta!.fee)
}

test.beforeAll(async ({ browser }) => {
  mkdirSync(out, { recursive: true })
  connection = new Connection(state.rpc, "confirmed")
  seller = Keypair.fromSecretKey(Uint8Array.from(state.wallets.seller.secretKey))
  buyer = Keypair.fromSecretKey(Uint8Array.from(state.wallets.buyer.secretKey))
  sellerPage = await signedIn(browser, seller, "/profile")
  buyerPage = await signedIn(browser, buyer, "/")
})
test.afterAll(async () => {
  await sellerPage?.context().close()
  await buyerPage?.context().close()
})

test("Market and Profile read the indexer and follow the live feed", async () => {
  await expect(buyerPage.locator("#m-fresh")).toHaveText("Up to date")
  await expect(buyerPage.locator("#m-left")).toHaveText("95 of 100 coins left")
  // The uniform inventory pool declares no values: the page says so instead of showing the demo yen figures.
  await expect(buyerPage.locator("#m-ev")).toHaveText("Not set")
  await expect(buyerPage.locator(".prize[data-design] .prize-row b").first()).toHaveText("Not set")
  await expect(buyerPage.locator(".pool-head p")).toHaveText("The machine declares no values")
  await expect(buyerPage.locator("[data-rate=common] b")).not.toHaveText("—")
  await expect(buyerPage.locator("#m-recent li")).toHaveCount(5)
  await expect(sellerPage.locator("#p-coins .prize")).toHaveCount(4)
  await expect(sellerPage.locator(".profile .tabs label")).toHaveText([
    "Coins",
    "Listings",
    "Offers",
    "Activity",
  ])
})

test("a deep-linked coin updates when its machine publishes a delayed SPL value", async ({
  page,
}) => {
  const serial = state.wallets.seller.serials[0]
  const inventory = Promise.withResolvers<void>()
  await page.route("**/api/live/stream*", (route) => route.fulfill({ status: 204 }))
  await page.route("**/api/inventory?**", async (route) => {
    const response = await route.fetch()
    const data: Inventory = await response.json()
    const machine = data.index.machine!
    const usdc = tokens.find((token) => token.id === "usdc")!
    machine.ticket = { mint: usdc.mint, amount: "1000000" }
    machine.decimals = 6
    machine.prizes.find((prize) => prize.serial === serial)!.declared = "4250000"
    await inventory.promise
    await route.fulfill({ response, json: data })
  })
  await page.goto(`/?coin=${serial}`)
  const price = coinSheet(page, serial).locator(".coin-price")
  await expect(price).toHaveText("Not setgacha value")
  inventory.resolve()
  await expect(price).toHaveText("4.25 USDCgacha value")
})

test("two tabs keep one offer signature and both show its original receipt on recovery", async ({
  browser,
}) => {
  const serial = state.wallets.seller.serials[0]
  const context = await browser.newContext()
  const first = await context.newPage()
  const other = await context.newPage()
  const captures = await Promise.all([first, other].map((p) => captureLocalOperation(p, state.rpc)))
  const signing = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let signatures = 0
  await injectWallet(first, buyer, {
    beforeSign: async () => {
      signatures++
      signing.resolve()
      await release.promise
    },
  })
  await injectWallet(other, buyer, {
    beforeSign: () => {
      throw new Error("Unexpected second signature request")
    },
  })
  await context.route("**/api/live/stream*", (route) => route.fulfill({ status: 204 }))
  const order = async (page: Page, price: string) => {
    const sheet = await openCoin(page, serial)
    await sheet.getByRole("button", { name: "Make offer" }).click()
    const dialog = trade(page, "Make offer")
    await dialog.getByRole("textbox").fill(price)
    return dialog
  }
  try {
    const original = await order(first, "0.2")
    const competing = await order(other, "0.4")
    let offline = true
    await first.route(state.rpc + "/**", async (route) => {
      const req = route.request().postDataJSON()
      if (offline && req.method === "getSignatureStatuses") return route.abort()
      if (offline && req.method === "getBlockHeight")
        return route.fulfill({ json: { jsonrpc: "2.0", id: req.id, result: 999999999 } })
      await route.continue()
    })
    await original.getByRole("button", { name: "Offer 0.2 SOL" }).click()
    await signing.promise
    await competing.getByRole("button", { name: "Offer 0.4 SOL" }).click()
    await expect(competing.getByRole("alert")).toContainText("being submitted in another tab")
    release.resolve()
    await expect(original.getByRole("button", { name: "Check transaction" })).toBeEnabled()
    // A reloaded tab reads the durable receipt; the still-open tab can recheck the exact same signature.
    const reopened = await order(other, "0.4")
    await reopened.getByRole("button", { name: "Offer 0.4 SOL" }).click()
    await expect(reopened.getByRole("heading", { name: "Offer of 0.2 SOL placed" })).toBeVisible()
    const tx = await reopened.getByRole("link", { name: "View transaction" }).getAttribute("href")
    await reopened.getByRole("button", { name: "Done" }).click()
    offline = false
    await original.getByRole("button", { name: "Check transaction" }).click()
    await expect(original.getByRole("heading", { name: "Offer of 0.2 SOL placed" })).toBeVisible()
    await expect(original.getByRole("link", { name: "View transaction" })).toHaveAttribute(
      "href",
      tx!,
    )
    await original.getByRole("button", { name: "Done" }).click()
    const sheet = coinSheet(first, serial)
    await sheet.getByRole("tab", { name: "Offers" }).click()
    await expect(sheet.getByRole("tabpanel")).toContainText("0.2 SOL · yours")
    const { offers } = await (await first.request.get("/api/market/coins/" + serial)).json()
    expect(offers).toHaveLength(1)
    expect(signatures).toBe(1)
    await expect
      .poll(() =>
        captures.flatMap((c) => c.operations).filter((op) => op.startsWith("operation_complete")),
      )
      .toEqual(["operation_complete/offer/on_chain"])
    await submit(
      buyer,
      await client().cancelOffer(buyer.publicKey, buyer.publicKey, BigInt(offers[0].nonce)),
    )
  } finally {
    release.resolve()
    await context.close()
  }
})

test("a new draw requires a fresh inventory read before asking for a signature", async ({
  browser,
}) => {
  const context = await browser.newContext()
  const page = await context.newPage()
  let signatures = 0
  await injectWallet(page, buyer, {
    beforeSign: () => {
      signatures++
    },
  })
  await page.goto("/?signer=injected")
  await page.getByRole("banner").getByRole("button", { name: "Sign in" }).click()
  const draw = page.getByRole("button", { name: "Draw one coin" })
  await expect(draw).toBeEnabled()
  await page.route("**/api/inventory?**", (route) =>
    route.fulfill({ status: 503, json: { error: "Inventory unavailable" } }),
  )
  await draw.click()
  await expect(page.getByText(/The Edition draw pool could not be confirmed/).first()).toBeVisible()
  expect(signatures).toBe(0)
  await context.close()
})

test("a listing reaches another visitor's Market over SSE, and the detail charts real sales", async () => {
  const [first] = state.wallets.seller.serials
  const design = asset(first).design
  await sellerPage
    .locator("#p-coins .prize")
    .filter({ hasText: asset(first).name })
    .click()
  const sheet = coinSheet(sellerPage, first)
  await expect(sheet.getByRole("figure")).toContainText("No sales yet")
  await expect(sheet.getByRole("figure")).not.toContainText("Demo data")
  await sellerPage.screenshot({ path: `${out}/detail-owner-desktop.png` })
  await sheet.getByRole("button", { name: "List for sale" }).click()
  const dialog = trade(sellerPage, "List for sale")
  await dialog.getByRole("textbox", { name: "Price" }).fill("0.5")
  // The breakdown is the program's arithmetic on the fee read from the chain.
  const s = split(SOL / 2n, state.feeBps, null)
  await expect(dialog.locator(".trade-lines")).toContainText("Marketplace fee 2.5%− 0.0125 SOL")
  await expect(dialog.locator(".trade-total")).toHaveText("You receive0.4875 SOL")
  expect(s.proceeds).toBe(487_500_000n)
  await sellerPage.screenshot({ path: `${out}/list-dialog-desktop.png` })
  await dialog.getByRole("button", { name: "List for 0.5 SOL" }).click()
  await expect(dialog.getByRole("heading", { name: "Listed for 0.5 SOL" })).toBeVisible()
  const escrow = client().listingAddress(coinAt(0).asset).toBase58()
  const listed = await checkReceipt(dialog, seller, first, "Listed", "Listed", escrow)
  expect(listed.changes[seller.publicKey.toBase58()]).toBe(-(await balance(escrow)) - listed.fee)
  // The buyer's Market was loaded before the listing existed and is not reloaded.
  const floor = buyerPage.locator(`.prize[data-design=${design}] .prize-floor`)
  await expect(floor).toHaveText(/0\.5 SOL$/)
  await dialog.getByRole("button", { name: "Done" }).click()
  await expect(sheet.locator(".chip-status")).toHaveText("Your listing")
  await expect(sheet.getByRole("button", { name: "Edit price" })).toBeVisible()
  await sellerPage.keyboard.press("Escape")
  await profileTab(sellerPage, "Listings").click()
  await expect(sellerPage.locator("#p-listings li")).toContainText("0.5 SOL")
})

test("buy now shows the split before signing and settles it exactly", async () => {
  const [first] = state.wallets.seller.serials
  const before = {
    seller: await balance(state.wallets.seller.address),
    treasury: await balance(state.treasury),
    listing: await balance(
      marketplace(connection, new PublicKey(state.marketProgram))
        .listingAddress(new PublicKey(state.wallets.seller.assets[0]))
        .toBase58(),
    ),
  }
  await buyerPage.locator(`.prize[data-design=${asset(first).design}]`).click()
  const sheet = coinSheet(buyerPage, first)
  await expect(sheet.locator(".chip-status")).toContainText("Listed by")
  await buyerPage.screenshot({ path: `${out}/detail-buyer-desktop.png` })
  await sheet.getByRole("button", { name: "Buy now · 0.5 SOL" }).click()
  const dialog = trade(buyerPage, "Buy now")
  await expect(dialog.locator(".trade-lines")).toBeHidden()
  await dialog.getByRole("button", { name: "Includes fees" }).click()
  await expect(dialog.locator(".trade-lines div")).toHaveText([
    "Fee 2.5% ·0.0125 SOL",
    "Royalty0 SOL",
  ])
  await dialog.getByRole("button", { name: "Hide fees" }).click()
  await expect(dialog.locator(".trade-total")).toHaveText("You pay0.5 SOL")
  await buyerPage.screenshot({ path: `${out}/buy-dialog-desktop.png` })
  await policy({ feeBps: 500 })
  await dialog.getByRole("button", { name: "Buy for 0.5 SOL" }).click()
  await expect(dialog.locator(".trade-status")).toContainText("The fee or royalty changed")
  expect(await owner(first)).not.toBe(state.wallets.buyer.address)
  await dialog.getByRole("button", { name: "Includes fees" }).click()
  await expect(dialog.locator(".trade-lines")).toContainText("Fee 5% ·0.025 SOL")
  await policy({ feeBps: 250 })
  await dialog.getByRole("button", { name: "Buy for 0.5 SOL" }).click()
  await expect(dialog.locator(".trade-lines")).toContainText("Fee 2.5% ·0.0125 SOL")
  await dialog.getByRole("button", { name: "Buy for 0.5 SOL" }).click()
  await expect(dialog.getByRole("heading", { name: `${asset(first).name} is yours` })).toBeVisible()
  const bought = await checkReceipt(
    dialog,
    buyer,
    first,
    "Sold",
    "Bought",
    buyer.publicKey.toBase58(),
  )
  expect(bought.changes[buyer.publicKey.toBase58()]).toBe(-500_000_000 - bought.fee)
  expect(bought.changes[client().listingAddress(coinAt(0).asset).toBase58()]).toBe(-before.listing)
  await dialog.getByRole("button", { name: "Done" }).click()
  expect(await owner(first)).toBe(state.wallets.buyer.address)
  // What the page showed is what moved: the fee to the treasury, the rest (and the listing's rent) to the seller.
  expect((await balance(state.treasury)) - before.treasury).toBe(12_500_000)
  expect((await balance(state.wallets.seller.address)) - before.seller).toBe(
    487_500_000 + before.listing,
  )
  // The sale is on the chart and in the activity, the floor is gone, and the seller sees it without a reload.
  await expect(sheet.locator(".chip-status")).toHaveText("Yours")
  await expect(sheet.getByRole("figure")).toHaveAttribute("aria-label", /latest 0\.5 SOL/)
  await sheet.getByRole("tab", { name: "Activity" }).click()
  await expect(sheet.getByRole("tabpanel")).toContainText("Sold for 0.5 SOL")
  await buyerPage.keyboard.press("Escape")
  await expect(buyerPage.locator(".prize-floor")).toHaveCount(0)
  await expect(sellerPage.locator("#p-listings")).toContainText("Nothing listed")
  await profileTab(sellerPage, "Activity").click()
  await expect(sellerPage.locator("#p-trades li").first()).toContainText("Sold")
  await expect(sellerPage.locator("#p-trades li").first()).toContainText("0.5 SOL")
})

for (const width of [1440, 390]) {
  test(`Market card price history matches settled sales, zero sales and a failed read at ${width}px`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width, height: width === 390 ? 844 : 900 },
    })
    const page = await context.newPage()
    await injectWallet(page, buyer)
    const [sold, unsold] = state.wallets.seller.serials
    for (const [serial, count] of [
      [sold, 1],
      [unsold, 0],
    ]) {
      const sheet = await openCoin(page, serial)
      const response = await page.request.get("/api/market/coins/" + serial)
      expect(response.ok()).toBe(true)
      const data = await response.json()
      expect(data.sales).toHaveLength(count)
      const chart = sheet.getByRole("figure")
      await expect(chart.getByRole("button", { name: "30D" })).toHaveAttribute(
        "aria-pressed",
        "true",
      )
      if (count) {
        expect(data.sales[0].price).toBe("500000000")
        await expect(chart.locator(".chart-read b")).toHaveText("0.5 SOL")
      } else await expect(chart).toContainText("The first sale starts the chart.")
      await chart.scrollIntoViewIfNeeded()
      console.log("Chart", {
        width,
        serial,
        count,
        range: "30D",
        label: await chart.getAttribute("aria-label"),
        bounds: await chart.boundingBox(),
      })
      await page.screenshot({ path: `${out}/chart-${width}-${count ? "sale" : "empty"}.png` })
      for (const range of ["7D", "All"]) {
        await chart.getByRole("button", { name: range, exact: true }).click()
        await expect(chart.getByRole("button", { name: range, exact: true })).toHaveAttribute(
          "aria-pressed",
          "true",
        )
      }
    }
    // A real outstanding offer makes the count appear on recovery; the other tabs must stay put.
    const nonce = BigInt(width)
    await submit(
      seller,
      await client().makeOffer(
        seller.publicKey,
        coinAt(0).asset,
        nonce,
        100_000_000n,
        (await chainTime()) + 3600,
      ),
    )
    await expect
      .poll(
        async () =>
          (await (await page.request.get("/api/market/coins/" + sold)).json()).offers.length,
      )
      .toBe(1)
    await page.route("**/api/market/coins/" + sold, (route) =>
      route.fulfill({ status: 503, json: { error: "Price index temporarily unavailable" } }),
    )
    const sheet = await openCoin(page, sold)
    const frame = sheet.locator(".chart-slot .chart")
    const retry = frame.getByRole("button", { name: "Try again" })
    const price = sheet.locator(".coin-price")
    const primary = sheet.getByRole("button", { name: "List for sale" })
    const offers = sheet.getByRole("tab", { name: "Offers" })
    await expect(frame.getByRole("status")).toHaveText("Price history unavailable")
    await expect(sheet.getByRole("button", { name: "Try again" })).toHaveCount(1)
    await expect(sheet.getByRole("alert")).toHaveCount(0)
    await expect(sheet.locator(".chip-status")).toHaveText("Yours")
    await expect(price).toHaveText("—")
    await expect(primary).toBeDisabled()
    await expect(offers).toBeDisabled()
    await expect(sheet.getByRole("tab")).toHaveText(["Details", "Offers", "Proof", "Activity"])
    await sheet.getByRole("tab", { name: "Activity" }).scrollIntoViewIfNeeded()
    const bounds = () =>
      sheet.evaluate((el) => {
        const rect = (selector: string) => {
          const { x, y, width, height } = el.querySelector(selector)!.getBoundingClientRect()
          return { x, y, width, height }
        }
        return {
          price: rect(".coin-price"),
          primary: rect(".coin-actions .btn"),
          chart: rect(".chart-slot .chart"),
          offers: rect('[data-tab="Offers"]'),
          proof: rect('[data-tab="Proof"]'),
          activity: rect('[data-tab="Activity"]'),
        }
      })
    const unavailable = await bounds()
    expect(unavailable.chart.height).toBe(236)
    await page.screenshot({ path: `${out}/chart-${width}-error.png` })
    await page.unroute("**/api/market/coins/" + sold)
    await retry.click()
    await expect(sheet.locator(".chart-read b")).toHaveText("0.5 SOL")
    await expect(price).toHaveText("0.5 SOLlast sale")
    await expect(primary).toBeEnabled()
    await expect(offers).toBeEnabled()
    await expect(offers).toContainText("1")
    const recovered = await bounds()
    expect(recovered).toEqual(unavailable)
    console.log(
      "Chart recovery",
      JSON.stringify({
        width,
        serial: sold,
        unavailable,
        recovered,
        price: await price.innerText(),
      }),
    )
    await page.screenshot({ path: `${out}/chart-${width}-recovered.png` })
    await submit(seller, await client().cancelOffer(seller.publicKey, seller.publicKey, nonce))
    if (width === 390) {
      const inventory = await (await page.request.get("/api/inventory?limit=1")).json()
      const inPool = inventory.index.pool.availableSerials[0]
      await page.route("**/api/market/coins/" + inPool, (route) =>
        route.fulfill({ status: 503, json: { error: "Price index temporarily unavailable" } }),
      )
      const pooled = await openCoin(page, inPool)
      await expect(pooled.getByText("Price history unavailable")).toBeVisible()
      await expect(pooled.getByRole("button", { name: "Draw for a chance" })).toBeEnabled()
      // The independently available asset data still powers its Proof and Activity. A real
      // asset-read error gets its own message and retry instead of a price-history message.
      await page.route("**/api/assets/" + sold, (route) =>
        route.fulfill({ status: 503, json: { error: "Asset details unavailable" } }),
      )
      const failed = await openCoin(page, sold)
      await expect(failed.getByRole("alert")).toContainText("Asset details unavailable")
      await expect(failed.getByText("Price history unavailable")).toHaveCount(0)
      await page.unroute("**/api/assets/" + sold)
      await failed.getByRole("button", { name: "Try again" }).click()
      await expect(failed.locator(".chart-read b")).toHaveText("0.5 SOL")
    }
    await context.close()
  })
}

test("an offer is made, reaches the holder live and is accepted", async () => {
  const second = state.wallets.seller.serials[1]
  const sheet = await openCoin(buyerPage, second)
  await sheet.getByRole("button", { name: "Make offer" }).click()
  const dialog = trade(buyerPage, "Make offer")
  await dialog.getByRole("textbox", { name: "Your offer" }).fill("0.3")
  await dialog.getByRole("button", { name: "30 days" }).click()
  await buyerPage.screenshot({ path: `${out}/offer-dialog-desktop.png` })
  await dialog.getByRole("button", { name: "Offer 0.3 SOL" }).click()
  await expect(dialog.getByRole("heading", { name: "Offer of 0.3 SOL placed" })).toBeVisible()
  const offer = await checkEscrowedOffer(dialog, second, 300_000_000)
  await dialog.getByRole("button", { name: "Done" }).click()
  await sheet.getByRole("tab", { name: /Offers/ }).click()
  await expect(sheet.getByRole("tabpanel")).toContainText("0.3 SOL · yours")

  // The seller's Profile was open the whole time.
  await profileTab(sellerPage, "Offers").click()
  const received = sellerPage.locator("#p-offers .row-group").first().locator("li")
  await expect(received).toContainText("0.3 SOL")
  await sellerPage.screenshot({ path: `${out}/profile-offers-desktop.png`, fullPage: true })
  const before = await balance(state.wallets.seller.address)
  await received.getByRole("button", { name: "Accept" }).click()
  const accept = trade(sellerPage, "Accept offer")
  await expect(accept.locator(".trade-total")).toHaveText("You receive0.2925 SOL")
  await accept.getByRole("button", { name: "Accept 0.3 SOL" }).click()
  await expect(accept.getByRole("heading", { name: "Sold for 0.3 SOL" })).toBeVisible()
  const sale = await checkReceipt(
    accept,
    seller,
    second,
    "Sold",
    "Sold",
    buyer.publicKey.toBase58(),
  )
  expect(sale.changes[state.treasury]).toBe(7_500_000)
  expect(sale.changes[buyer.publicKey.toBase58()]).toBe(offer.rent)
  expect(sale.changes[offer.address]).toBe(-300_000_000 - offer.rent)
  await accept.getByRole("button", { name: "Done" }).click()
  expect(await owner(second)).toBe(state.wallets.buyer.address)
  // 0.3 SOL less the 2.5% fee, less the network fee of the seller's own transaction.
  const gained = (await balance(state.wallets.seller.address)) - before
  expect(gained).toBe(292_500_000 - sale.fee)
  await expect(sellerPage.locator("#p-offers")).toContainText("No offers on your coins yet.")
  await buyerPage.keyboard.press("Escape")
})

test("a listing is repriced and delisted, and an offer is cancelled with a full refund", async () => {
  const third = state.wallets.seller.serials[2]
  const sellerHits = await captureLocalOperation(sellerPage, state.rpc)
  const buyerHits = await captureLocalOperation(buyerPage, state.rpc)
  const sheet = await openCoin(sellerPage, third)
  await sheet.getByRole("button", { name: "List for sale" }).click()
  let dialog = trade(sellerPage, "List for sale")
  await dialog.getByRole("textbox", { name: "Price" }).fill("1")
  await dialog.getByRole("button", { name: "List for 1 SOL" }).click()
  await dialog.getByRole("button", { name: "Done" }).click()
  await sheet.getByRole("button", { name: "Edit price" }).click()
  dialog = trade(sellerPage, "Edit price")
  await expect(dialog.getByRole("textbox", { name: "Price" })).toHaveValue("1")
  await dialog.getByRole("textbox", { name: "Price" }).fill("0.8")
  await dialog.getByRole("button", { name: "Update to 0.8 SOL" }).click()
  await dialog.getByRole("button", { name: "Done" }).click()
  await expect(sheet.locator(".coin-price")).toContainText("0.8 SOL")
  await sheet.getByRole("button", { name: "Delist" }).click()
  dialog = trade(sellerPage, "Delist")
  await dialog.getByRole("button", { name: "Delist and return the coin" }).click()
  await expect(dialog.getByRole("heading", { name: /Delisted/ })).toBeVisible()
  await dialog.getByRole("button", { name: "Done" }).click()
  expect(await owner(third)).toBe(state.wallets.seller.address)
  await expect(sheet.locator(".chip-status")).toHaveText("Yours")
  await expect(sheet.getByRole("button", { name: "List for sale" })).toBeVisible()

  const buyerSheet = await openCoin(buyerPage, third)
  await buyerSheet.getByRole("button", { name: "Make offer" }).click()
  dialog = trade(buyerPage, "Make offer")
  await dialog.getByRole("textbox", { name: "Your offer" }).fill("0.2")
  await dialog.getByRole("button", { name: "Offer 0.2 SOL" }).click()
  const offer = await checkEscrowedOffer(dialog, third, 200_000_000)
  await dialog.getByRole("button", { name: "Done" }).click()
  const escrowed = await balance(state.wallets.buyer.address)
  await buyerSheet.getByRole("tab", { name: /Offers/ }).click()
  await buyerSheet.getByRole("button", { name: "Cancel" }).click()
  dialog = trade(buyerPage, "Cancel offer")
  await cancelAndCheckRefund(dialog, third, escrowed)
  const cancelled = await checkReceipt(
    dialog,
    buyer,
    third,
    "OfferCancelled",
    "Offer cancelled",
    seller.publicKey.toBase58(),
  )
  await expect
    .poll(() =>
      [...sellerHits.operations, ...buyerHits.operations].filter(
        (op) => !op.startsWith("operation_start"),
      ),
    )
    .toEqual([
      "operation_complete/list/on_chain",
      "operation_complete/reprice/on_chain",
      "operation_cancel/delist/on_chain",
      "operation_complete/offer/on_chain",
      "operation_cancel/cancel/on_chain",
    ])
  expect(cancelled.changes[offer.address]).toBe(-200_000_000 - offer.rent)
  expect(cancelled.changes[buyer.publicKey.toBase58()]).toBe(
    200_000_000 + offer.rent - cancelled.fee,
  )
  await dialog.getByRole("button", { name: "Done" }).click()
  await expect(buyerSheet.getByRole("tabpanel")).toContainText("No offers yet.")
})

test("a fee change after the dialog opened asks the seller again and never lowers their minimum", async () => {
  const third = state.wallets.seller.serials[2]
  const listing = () => client().readListing(coinAt(2).asset)
  try {
    // List: 1 SOL shows 0.975 at 2.5%. The fee doubles before the seller confirms.
    const sheet = await openCoin(sellerPage, third)
    await sheet.getByRole("button", { name: "List for sale" }).click()
    let dialog = trade(sellerPage, "List for sale")
    await dialog.getByRole("textbox", { name: "Price" }).fill("1")
    await expect(dialog.locator(".trade-total")).toHaveText("You receive0.975 SOL")
    await policy({ feeBps: 500 })
    await dialog.getByRole("button", { name: "List for 1 SOL" }).click()
    await expect(dialog.locator(".trade-status")).toContainText("The fee or royalty changed")
    // Nothing was signed, and the dialog now shows what 5% leaves.
    expect(await listing()).toBeNull()
    await expect(dialog.locator(".trade-lines")).toContainText("Marketplace fee 5%− 0.05 SOL")
    await expect(dialog.locator(".trade-total")).toHaveText("You receive0.95 SOL")
    await dialog.getByRole("button", { name: "List for 1 SOL" }).click()
    await expect(dialog.getByRole("heading", { name: "Listed for 1 SOL" })).toBeVisible()
    expect((await listing())!.minProceeds.toString()).toBe("950000000")
    await dialog.getByRole("button", { name: "Done" }).click()

    // Edit price: 2 SOL shows 1.9 at 5%. The fee returns to 2.5% before the seller confirms.
    await sheet.getByRole("button", { name: "Edit price" }).click()
    dialog = trade(sellerPage, "Edit price")
    await dialog.getByRole("textbox", { name: "Price" }).fill("2")
    await expect(dialog.locator(".trade-total")).toHaveText("You receive1.9 SOL")
    await policy({ feeBps: 250 })
    await dialog.getByRole("button", { name: "Update to 2 SOL" }).click()
    await expect(dialog.locator(".trade-status")).toContainText("The fee or royalty changed")
    expect((await listing())!.price.toString()).toBe("1000000000")
    await expect(dialog.locator(".trade-total")).toHaveText("You receive1.95 SOL")
    await dialog.getByRole("button", { name: "Update to 2 SOL" }).click()
    await expect(dialog.getByRole("heading", { name: "Price updated to 2 SOL" })).toBeVisible()
    expect((await listing())!.minProceeds.toString()).toBe("1950000000")
    await dialog.getByRole("button", { name: "Done" }).click()
    await sellerPage.keyboard.press("Escape")

    // Accept: a 0.4 SOL offer shows 0.39. The fee doubles before the seller confirms.
    const expiry = (await chainTime()) + 3600
    await submit(
      buyer,
      await client().makeOffer(buyer.publicKey, coinAt(2).asset, 77n, 400_000_000n, expiry),
    )
    await profile(sellerPage, "Offers")
    const received = sellerPage.locator("#p-offers .row-group").first().locator("li")
    await received.getByRole("button", { name: "Accept" }).click()
    dialog = trade(sellerPage, "Accept offer")
    await expect(dialog.locator(".trade-total")).toHaveText("You receive0.39 SOL")
    await policy({ feeBps: 500 })
    const before = await balance(state.wallets.seller.address)
    await dialog.getByRole("button", { name: "Accept 0.4 SOL" }).click()
    await expect(dialog.locator(".trade-status")).toContainText("The fee or royalty changed")
    expect(await owner(third)).not.toBe(state.wallets.buyer.address)
    expect(await balance(state.wallets.seller.address)).toBe(before)
    await expect(dialog.locator(".trade-total")).toHaveText("You receive0.38 SOL")
    await dialog.getByRole("button", { name: "Accept 0.4 SOL" }).click()
    await expect(dialog.getByRole("heading", { name: "Sold for 0.4 SOL" })).toBeVisible()
    await dialog.getByRole("button", { name: "Done" }).click()
    expect(await owner(third)).toBe(state.wallets.buyer.address)
  } finally {
    await policy({})
  }
})

test("while trading is paused the seller still delists and the bidder still cancels", async () => {
  const fourth = state.wallets.seller.serials[3]
  const expiry = (await chainTime()) + 3600
  await submit(seller, await client().list(seller.publicKey, coinAt(3), SOL, 900_000_000n, expiry))
  await submit(
    buyer,
    await client().makeOffer(buyer.publicKey, coinAt(3).asset, 78n, 200_000_000n, expiry),
  )
  // Feed the browser an actual Core collection with a 100% royalty. The indexed Edition
  // collection has no royalty; only the read-side quote changes, and withdrawals still settle on chain.
  const royaltyCollection = Keypair.generate()
  await sendAndConfirmTransaction(
    connection,
    new Transaction().add(
      new TransactionInstruction({
        programId: coreProgram,
        keys: [
          { pubkey: royaltyCollection.publicKey, isSigner: true, isWritable: true },
          { pubkey: seller.publicKey, isSigner: false, isWritable: false },
          { pubkey: seller.publicKey, isSigner: true, isWritable: true },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
        data: Buffer.from(
          getCreateCollectionV2InstructionDataSerializer().serialize({
            name: "Local royalty fixture",
            uri: "",
            plugins: [
              {
                plugin: {
                  __kind: "Royalties",
                  fields: [
                    {
                      basisPoints: 10000,
                      creators: [
                        { address: publicKey(seller.publicKey.toBase58()), percentage: 100 },
                      ],
                      ruleSet: { __kind: "None" },
                    },
                  ],
                },
                authority: null,
              },
            ],
          }),
        ),
      }),
    ),
    [seller, royaltyCollection],
    { commitment: "confirmed" },
  )
  const royaltyRead = async (route: Route) => {
    const req = route.request().postDataJSON()
    if (req.method !== "getMultipleAccounts" || req.params[0][1] !== state.collection)
      return route.continue()
    req.params[0][1] = royaltyCollection.publicKey.toBase58()
    await route.fulfill({ response: await route.fetch({ postData: req }) })
  }
  await sellerPage.route(state.rpc + "/**", royaltyRead)
  try {
    const sheet = await openCoin(sellerPage, fourth)
    await sheet.getByRole("button", { name: "Edit price" }).click()
    const edit = trade(sellerPage, "Edit price")
    await expect(edit.getByRole("alert")).toHaveText("Fee and royalty exceed the price")
    await expect(edit.getByRole("button", { name: /Update to/ })).toBeDisabled()
    await edit.getByRole("textbox").fill("0.000000001")
    await expect(edit.locator(".trade-total")).toHaveText("You receive0 SOL")
    await expect(edit.getByRole("button", { name: /Update to/ })).toBeEnabled()
    await edit.getByRole("button", { name: "Close" }).click()
    await policy({ paused: true })
    // The indexer drops paused orders from its public lists; the wallet's own orders are still on Profile.
    await profile(sellerPage, "Listings")
    const row = sellerPage.locator("#p-listings li").filter({ hasText: asset(fourth).name })
    await expect(sellerPage.locator("#p-listings .notice")).toContainText("Trading is paused")
    await expect(row.locator(".row-actions").getByRole("button")).toHaveText(["Delist"])
    await row.getByRole("button", { name: "Delist" }).click()
    let dialog = trade(sellerPage, "Delist")
    await dialog.getByRole("button", { name: "Delist and return the coin" }).click()
    await expect(dialog.getByRole("heading", { name: /Delisted/ })).toBeVisible()
    await dialog.getByRole("button", { name: "Done" }).click()
    expect(await owner(fourth)).toBe(state.wallets.seller.address)
    await expect(row).toHaveCount(0)

    await profile(buyerPage, "Offers")
    const made = buyerPage.locator("#p-offers li").filter({ hasText: asset(fourth).name })
    const escrowed = await balance(state.wallets.buyer.address)
    let reads = 0
    const blockCoin = (route: Route) => {
      const req = route.request().postDataJSON()
      if (req?.method === "getAccountInfo" && req.params[0] === coinAt(3).asset.toBase58()) {
        reads++
        return route.abort()
      }
      return route.continue()
    }
    await buyerPage.route(state.rpc + "/**", blockCoin)
    await made.getByRole("button", { name: "Cancel" }).click()
    dialog = trade(buyerPage, "Cancel offer")
    await cancelAndCheckRefund(dialog, fourth, escrowed)
    await buyerPage.unroute(state.rpc + "/**", blockCoin)
    expect(reads).toBe(0)
    await dialog.getByRole("button", { name: "Done" }).click()
    await expect(made).toHaveCount(0)
  } finally {
    await sellerPage.unroute(state.rpc + "/**", royaltyRead)
    await policy({})
  }
})

test("after expiry the coin and the SOL stay in escrow until the page takes them back", async () => {
  test.setTimeout(180_000)
  const fourth = state.wallets.seller.serials[3]
  const expiry = (await chainTime()) + 15
  await submit(seller, await client().list(seller.publicKey, coinAt(3), SOL, 900_000_000n, expiry))
  await submit(
    buyer,
    await client().makeOffer(buyer.publicKey, coinAt(3).asset, 79n, 200_000_000n, expiry),
  )
  await profile(sellerPage, "Listings")
  const row = sellerPage.locator("#p-listings li").filter({ hasText: asset(fourth).name })
  await expect(row.locator(".row-actions").getByRole("button")).toHaveText(["Edit price", "Delist"])
  // The clock passes the expiry. Nothing moves by itself: the coin is still owned by the listing account.
  await expect.poll(chainTime, { timeout: 60_000 }).toBeGreaterThan(expiry)
  await sellerPage.reload()
  await sellerPage.getByRole("banner").getByRole("button", { name: "Sign in" }).click()
  await profileTab(sellerPage, "Listings").click()
  await expect(row).toContainText("Expired · delist to get the coin back")
  await expect(row.locator(".row-actions").getByRole("button")).toHaveText(["Delist"])
  expect(await owner(fourth)).not.toBe(state.wallets.seller.address)
  await sellerPage.screenshot({ path: `${out}/profile-expired-listing-desktop.png` })
  await row.getByRole("button", { name: "Delist" }).click()
  let dialog = trade(sellerPage, "Delist")
  await expect(dialog.locator(".trade-lines")).toContainText("Expired at1 SOL")
  await dialog.getByRole("button", { name: "Delist and return the coin" }).click()
  await expect(dialog.getByRole("heading", { name: /Delisted/ })).toBeVisible()
  await dialog.getByRole("button", { name: "Done" }).click()
  expect(await owner(fourth)).toBe(state.wallets.seller.address)

  await profile(buyerPage, "Offers")
  const made = buyerPage.locator("#p-offers li").filter({ hasText: asset(fourth).name })
  await expect(made).toContainText("Expired · cancel to get your SOL back")
  const escrowed = await balance(state.wallets.buyer.address)
  await made.getByRole("button", { name: "Cancel" }).click()
  dialog = trade(buyerPage, "Cancel offer")
  await expect(dialog.locator(".trade-status")).toContainText("This offer expired")
  await cancelAndCheckRefund(dialog, fourth, escrowed)
  await dialog.getByRole("button", { name: "Done" }).click()
  await expect(made).toHaveCount(0)
  await buyerPage.goto("/?signer=injected")
})

test("a rejected signature sends nothing and says so", async ({ browser }) => {
  const fourth = state.wallets.seller.serials[3]
  const context = await browser.newContext()
  const page = await context.newPage()
  await injectWallet(page, seller, {
    beforeSign: () => {
      throw new Error("User rejected the request")
    },
  })
  const cap = await captureLocalOperation(page, state.rpc)
  const sheet = await openCoin(page, fourth)
  await sheet.getByRole("button", { name: "List for sale" }).click()
  const dialog = trade(page, "List for sale")
  await dialog.getByRole("textbox", { name: "Price" }).fill("2")
  await dialog.getByRole("button", { name: "List for 2 SOL" }).click()
  await expect(dialog.getByRole("status")).toContainText("Signature cancelled. Nothing was sent.")
  await expect(dialog.getByRole("button", { name: "List for 2 SOL" })).toBeEnabled()
  expect(await owner(fourth)).toBe(state.wallets.seller.address)
  expect(cap.operations).toEqual(["operation_start/list/on_chain"])
  await context.close()
})

test("a confirmed change reaches an open page within a second", async () => {
  // Measured from the moment the sender sees its transaction confirmed to the moment the floor chip is in
  // another visitor's DOM: indexer poll and commit, SSE through the Worker, refetch, paint.
  const fourth = state.wallets.seller.serials[3]
  const market = marketplace(connection, new PublicKey(state.marketProgram))
  const coin = {
    asset: new PublicKey(state.wallets.seller.assets[3]),
    collection: new PublicKey(state.collection),
  }
  const send = (ix: Parameters<Transaction["add"]>[0]) =>
    sendAndConfirmTransaction(
      connection,
      new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 }), ix),
      [seller],
      { commitment: "confirmed" },
    )
  await buyerPage.goto("/?signer=injected")
  await expect(buyerPage.locator("#m-fresh")).toHaveText("Up to date")
  const floor = buyerPage.locator(`.prize[data-design=${asset(fourth).design}] .prize-floor`)
  const samples: number[] = []
  for (let i = 0; i < 5; i++) {
    const expiry = Math.floor(Date.now() / 1000) + 3600
    await send(await market.list(seller.publicKey, coin, SOL, 900_000_000n, expiry))
    let at = performance.now()
    await floor.waitFor({ state: "attached", timeout: 10_000 })
    samples.push(performance.now() - at)
    await send(await market.delist(seller.publicKey, seller.publicKey, coin))
    at = performance.now()
    await floor.waitFor({ state: "detached", timeout: 10_000 })
    samples.push(performance.now() - at)
  }
  samples.sort((a, b) => a - b)
  const median = samples[Math.floor(samples.length / 2)]
  const line = `SSE latency over ${samples.length} changes: median ${Math.round(median)} ms, max ${Math.round(samples.at(-1)!)} ms`
  console.log(line)
  test.info().annotations.push({ type: "latency", description: line })
  expect(median).toBeLessThan(1000)
})

test("the feed resumes after the connection drops and replays what was missed", async ({
  browser,
  baseURL,
}) => {
  const fourth = state.wallets.seller.serials[3]
  const market = marketplace(connection, new PublicKey(state.marketProgram))
  const coin = {
    asset: new PublicKey(state.wallets.seller.assets[3]),
    collection: new PublicKey(state.collection),
  }
  const context = await browser.newContext()
  const page = await context.newPage()
  // A real HTTP response remains open until Chromium consumes an event ID. The next connection
  // waits until the local indexer has persisted a listing, then forwards to the actual Worker stream.
  const upstream = new URL(baseURL!)
  if (!["127.0.0.1", "localhost"].includes(upstream.hostname))
    throw new Error("Local Worker required")
  const streams: string[] = []
  let first: ServerResponse | undefined
  let resumedId: string | string[] | undefined
  let release = () => {}
  const gate = new Promise<void>((resolve) => (release = resolve))
  const relay = createServer(async (req, res) => {
    const url = new URL(req.url!, upstream)
    if (url.pathname === "/api/live/stream") {
      streams.push(url.href)
      if (streams.length === 1) {
        first = res
        const cursor = url.searchParams.get("cursor")
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" })
        res.write(`id: ${cursor}\nevent: update\ndata: {"cursor":${cursor},"keys":{}}\n\n`)
        return
      }
      resumedId = req.headers["last-event-id"]
      await gate
    }
    const proxied = forward(
      url,
      { headers: { ...req.headers, host: upstream.host }, method: req.method },
      (answer) => {
        res.writeHead(answer.statusCode!, answer.headers)
        answer.pipe(res)
      },
    )
    proxied.on("error", () => res.destroy())
    res.on("close", () => proxied.destroy())
    req.pipe(proxied)
  })
  await new Promise<void>((resolve) => relay.listen(0, "127.0.0.1", resolve))
  const cdp = await context.newCDPSession(page)
  await cdp.send("Network.enable")
  const frame = new Promise<string>((resolve) =>
    cdp.on("Network.eventSourceMessageReceived", (e) => resolve(e.eventId)),
  )
  try {
    await page.goto(`http://127.0.0.1:${(relay.address() as AddressInfo).port}/`)
    expect(await frame).toBe(new URL(streams[0]).searchParams.get("cursor")!)
    first!.end()
    const floor = page.locator(`.prize[data-design=${asset(fourth).design}] .prize-floor`)
    await expect(page.locator("#m-fresh")).toHaveText("Reconnecting…")
    await expect(floor).toHaveCount(0)
    await sendAndConfirmTransaction(
      connection,
      new Transaction().add(
        ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 }),
        await market.list(
          seller.publicKey,
          coin,
          2n * SOL,
          1_900_000_000n,
          Math.floor(Date.now() / 1000) + 3600,
        ),
      ),
      [seller],
      { commitment: "confirmed" },
    )
    await expect
      .poll(async () => {
        const snapshot = await (
          await page.request.get(new URL("/api/market/overview", upstream).href)
        ).json()
        return snapshot.listings.some(
          (listing: { asset: string }) => listing.asset === coin.asset.toBase58(),
        )
      })
      .toBe(true)
    await expect.poll(() => streams.length, { timeout: 30_000 }).toBeGreaterThan(1)
    await expect(floor).toHaveCount(0)
    release()
    await expect(page.locator("#m-fresh")).toHaveText("Up to date")
    // The page was never reloaded: the listing arrives because the feed resumed at the snapshot's cursor.
    await expect(floor).toHaveText(/2 SOL$/)
    expect(resumedId).toBe(new URL(streams[0]).searchParams.get("cursor")!)
    expect(new URL(streams[1]).searchParams.get("cursor")).toBe(
      new URL(streams[0]).searchParams.get("cursor"),
    )
  } finally {
    release()
    await context.close()
    relay.closeAllConnections()
    relay.close()
  }
})

test("a signed-out visitor who starts a trade signs in and returns to the coin", async ({
  browser,
}) => {
  const fourth = state.wallets.seller.serials[3]
  const context = await browser.newContext()
  const page = await context.newPage()
  const analytics = await captureLocalOperation(page, state.rpc)
  await injectWallet(page, buyer)
  await page.goto(`/?coin=${pad(fourth)}&signer=injected`)
  const sheet = coinSheet(page, fourth)
  await sheet.getByRole("button", { name: "Buy now · 2 SOL" }).click()
  await expect(page.getByRole("link", { name: "Your profile" })).toBeVisible()
  await sheet.getByRole("button", { name: "Buy now · 2 SOL" }).click()
  await expect(trade(page, "Buy now").locator(".trade-total")).toHaveText("You pay2 SOL")
  expect(analytics.names.filter((name) => name === "coin_detail_open")).toHaveLength(1)
  await context.close()
})

for (const [name, viewport] of [
  ["a phone", { width: 390, height: 844 }],
  ["a desktop", { width: 1440, height: 900 }],
] as const)
  test(`with trading on, the pages load without layout shift on ${name}`, async ({ browser }) => {
    const fourth = state.wallets.seller.serials[3]
    for (const path of ["/", `/?coin=${pad(fourth)}`, "/profile"]) {
      const context = await browser.newContext()
      const page = await context.newPage()
      const shifts = await loadShifts(page, path, viewport, async () => {
        // The floor chip and the listed coin's price arrived from the indexer during the measured load.
        if (path === "/") await expect(page.locator(".prize-floor")).toHaveCount(1)
        else if (path !== "/profile")
          await expect(page.getByRole("button", { name: /Buy now/ })).toBeVisible()
      })
      const total = shifts.reduce((sum, shift) => sum + shift.value, 0)
      console.log(`CLS (trading on) ${path} ${viewport.width}px: ${total.toFixed(4)}`)
      expect(shifts.filter((shift) => shift.value > 0.01)).toEqual([])
      expect(total).toBeLessThan(0.01)
      await context.close()
    }
  })

test("phone layouts of the trading views", async ({ browser }) => {
  const fourth = state.wallets.seller.serials[3]
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  })
  const page = await context.newPage()
  await injectWallet(page, buyer)
  await page.goto("/?signer=injected")
  await page.getByRole("banner").getByRole("button", { name: "Sign in" }).click()
  await expect(page.locator(".prize-floor")).toHaveCount(1)
  await page.screenshot({ path: `${out}/market-mobile.png`, fullPage: true })
  await page.locator(`.prize[data-design=${asset(fourth).design}]`).click()
  const sheet = coinSheet(page, fourth)
  await expect(sheet.getByRole("button", { name: /Buy now/ })).toBeVisible()
  await page.screenshot({ path: `${out}/detail-buyer-mobile.png` })
  await sheet.getByRole("button", { name: /Buy now/ }).click()
  await expect(trade(page, "Buy now").locator(".trade-total")).toHaveText("You pay2 SOL")
  await page.screenshot({ path: `${out}/buy-dialog-mobile.png` })
  await page.keyboard.press("Escape")
  await page.keyboard.press("Escape")
  await page.goto("/profile?signer=injected")
  await page.getByRole("banner").getByRole("button", { name: "Sign in" }).click()
  await expect(page.locator("#p-coins .prize")).toHaveCount(4)
  await page.screenshot({ path: `${out}/profile-mobile.png`, fullPage: true })
  // The holder's view of one of their coins.
  await page.locator("#p-coins .prize").first().click()
  await expect(page.getByRole("button", { name: "List for sale" })).toBeVisible()
  await page.screenshot({ path: `${out}/detail-owner-mobile.png` })
  await page.keyboard.press("Escape")
  // The four tabs fit a phone without scrolling the page sideways.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await context.close()
  await buyerPage.screenshot({ path: `${out}/market-desktop.png`, fullPage: true })
  await sellerPage.goto("/profile?signer=injected")
  await sellerPage.getByRole("banner").getByRole("button", { name: "Sign in" }).click()
  await profileTab(sellerPage, "Listings").click()
  await expect(sellerPage.locator("#p-listings li")).toHaveCount(1)
  await sellerPage.screenshot({ path: `${out}/profile-listings-desktop.png`, fullPage: true })
})

function stagedWallet(browser: Browser) {
  const stages = ["sign", "send", "confirm"] as const
  // Each stage of a transaction waits for its gate, so the dialog can be captured in that state.
  const release: Record<string, () => void> = {}
  const gates: Record<string, Promise<void>> = {}
  const controls = { reject: false, loseStatus: false }
  const hold = () => {
    for (const stage of stages) gates[stage] = new Promise((resolve) => (release[stage] = resolve))
  }
  const open = () => {
    for (const stage of stages) gates[stage] = Promise.resolve()
  }
  open()
  async function gated(options: Parameters<Browser["newContext"]>[0], key: Keypair) {
    const context = await browser.newContext(options)
    const page = await context.newPage()
    await injectWallet(page, key, {
      beforeSign: async () => {
        if (controls.reject) throw new Error("User rejected the request")
        await gates.sign
      },
    })
    await page.route(state.rpc + "/**", async (route) => {
      const body = route.request().postData() ?? ""
      if (body.includes('"sendTransaction"')) await gates.send
      if (body.includes('"getSignatureStatuses"')) {
        await gates.confirm
        if (controls.loseStatus) {
          controls.loseStatus = false
          return route.abort()
        }
      }
      await route.continue()
    })
    return page
  }
  return { gated, controls, hold, open, release }
}

// Design evidence: the states and edge cases a reviewer cannot see in a single happy-path screenshot. Each
// capture is also checked (the button does not move between states, the chip clears the tier label, rows fit).
test("trade dialog states, worst-case amounts, keyboard focus and phone rows", async ({
  browser,
}) => {
  test.setTimeout(240_000)
  const fourth = state.wallets.seller.serials[3]
  const WORST = "12345.678901234"
  const phone = {
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  }
  const { gated, controls, hold, release, open } = stagedWallet(browser)
  const top = async (page: Page) =>
    (await page.locator("dialog.narrow button[type=submit]").boundingBox())!.y

  // Desktop, the seller edits a listing to the longest amount the field accepts.
  const desk = await gated({ viewport: { width: 1440, height: 1000 } }, seller)
  const sheet = await openCoin(desk, fourth)
  await sheet.getByRole("button", { name: "Edit price" }).click()
  let dialog = trade(desk, "Edit price")
  const box = dialog.getByRole("textbox", { name: "Price" })
  await box.fill(WORST)
  await expect(dialog.locator(".trade-total")).toHaveText("You receive12,037.036928704 SOL")
  // The title keeps the serial whatever the name's length, and nothing in the dialog scrolls sideways.
  await expect(dialog.locator(".trade-head h2 span").last()).toHaveText("#" + pad(fourth))
  expect(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true)
  await desk.screenshot({ path: `${out}/evidence-desktop-worst-amount.png` })
  const idle = await top(desk)
  await desk.keyboard.press("Tab")
  await expect(dialog.getByRole("button", { name: "7 days" })).toBeFocused()
  await desk.screenshot({ path: `${out}/evidence-desktop-focus-chip.png` })
  await desk.keyboard.press("Tab")
  await desk.keyboard.press("Tab")
  await desk.keyboard.press("Tab")
  const cta = dialog.locator("button[type=submit]")
  await expect(cta).toBeFocused()
  await desk.screenshot({ path: `${out}/evidence-desktop-focus-button.png` })

  // The wallet refuses: the reason takes the note's place above the button, and the button stays where it was.
  controls.reject = true
  await desk.keyboard.press("Enter")
  await expect(dialog.locator(".trade-status")).toContainText("Signature cancelled")
  expect(await top(desk)).toBe(idle)
  await desk.screenshot({ path: `${out}/evidence-desktop-state-error.png` })
  controls.reject = false

  hold()
  await cta.click()
  for (const [stage, label] of [
    ["sign", "Confirm in your wallet…"],
    ["send", "Sending…"],
    ["confirm", "Confirming on Solana…"],
  ] as const) {
    await expect(cta).toHaveText(label)
    expect(await top(desk)).toBe(idle)
    await desk.screenshot({ path: `${out}/evidence-desktop-state-${stage}.png` })
    release[stage]()
  }
  await expect(dialog.getByRole("heading", { name: /Price updated to 12,345/ })).toBeVisible()
  await desk.screenshot({ path: `${out}/evidence-desktop-state-done.png` })
  await dialog.getByRole("button", { name: "Done" }).click()
  open()

  // Phone: a five-figure floor on a two-column card sits beside the tier label, not over it.
  const visitor = await (await browser.newContext(phone)).newPage()
  await visitor.goto("/")
  const card = visitor.locator(`.prize[data-design=${asset(fourth).design}]`)
  await expect(card.locator(".prize-floor")).toHaveText(/12\.3K SOL$/)
  const [chip, label] = await Promise.all([
    card.locator(".prize-floor").boundingBox(),
    card.locator(".tier-label").boundingBox(),
  ])
  expect(chip!.x).toBeGreaterThan(label!.x + label!.width)
  await card.scrollIntoViewIfNeeded()
  await visitor.screenshot({ path: `${out}/evidence-mobile-floor-chip.png` })
  await visitor.context().close()

  // Phone, the bidder: the offer dialog with the amount focused, then the offer in Profile.
  const bidder = await gated(phone, buyer)
  const bidSheet = await openCoin(bidder, fourth)
  await bidSheet.getByRole("button", { name: "Make offer" }).click()
  dialog = trade(bidder, "Make offer")
  await dialog.getByRole("textbox", { name: "Your offer" }).fill("0.25")
  await expect(dialog.getByRole("textbox", { name: "Your offer" })).toBeFocused()
  await bidder.screenshot({ path: `${out}/evidence-mobile-offer-dialog.png` })
  await dialog.getByRole("button", { name: "Offer 0.25 SOL" }).click()
  await expect(dialog.getByRole("heading", { name: "Offer of 0.25 SOL placed" })).toBeVisible()
  await bidder.screenshot({ path: `${out}/evidence-mobile-state-done.png` })
  await dialog.getByRole("button", { name: "Done" }).click()
  await profile(bidder, "Offers")
  await expect(bidder.locator("#p-offers li")).toHaveCount(1)
  await bidder.screenshot({
    path: `${out}/evidence-mobile-profile-offers-made.png`,
    fullPage: true,
  })
  await bidder.context().close()

  // Phone, the seller: rows with their actions, and the list dialog with the worst-case amount.
  const owner = await gated(phone, seller)
  for (const tab of ["Offers", "Listings"] as const) {
    await profile(owner, tab)
    const row = owner.locator(tab === "Offers" ? "#p-offers li" : "#p-listings li").first()
    await expect(row).toBeVisible()
    // Touch targets are at least 44px tall, and the row neither clips nor scrolls sideways.
    for (const button of await row.locator(".row-actions button").all())
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    expect(await row.evaluate((r) => r.scrollWidth <= r.clientWidth)).toBe(true)
    expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    )
    await owner.screenshot({
      path: `${out}/evidence-mobile-profile-${tab.toLowerCase()}.png`,
      fullPage: true,
    })
  }
  await owner.locator("#p-listings li").first().getByRole("button", { name: "Edit price" }).click()
  dialog = trade(owner, "Edit price")
  await expect(dialog.getByRole("textbox", { name: "Price" })).toHaveValue(WORST)
  await dialog.getByRole("textbox", { name: "Price" }).focus()
  await expect(dialog.locator(".trade-total")).toHaveText("You receive12,037.036928704 SOL")
  expect(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true)
  await owner.screenshot({ path: `${out}/evidence-mobile-list-dialog-worst.png` })
  await owner.context().close()
  await desk.context().close()
})

for (const width of [1440, 390]) {
  test(`trade confirmations and profile cards at ${width}px`, async ({ browser }) => {
    test.setTimeout(240_000)
    const serial = state.wallets.buyer.serials[0]
    const settings = {
      viewport: { width, height: width === 390 ? 844 : 1000 },
      hasTouch: width === 390,
    }
    const { gated, controls, hold, release, open } = stagedWallet(browser)
    const holder = await gated(settings, buyer)
    const bidder = await gated(settings, seller)
    const shot = (page: Page, name: string) =>
      page.screenshot({ path: `${out}/${width}-${name}.png` })
    const dialog = (page: Page) => page.locator("dialog.narrow")
    const box = async (page: Page) => ({
      height: (await dialog(page).boundingBox())!.height,
      buttonY: (await dialog(page).locator(".btn-primary").boundingBox())!.y,
    })
    async function confirm(page: Page, name: string) {
      const modal = dialog(page)
      const cta = modal.locator("button[type=submit]")
      await expect(cta).toBeEnabled()
      await shot(page, name + "-ready")
      const start = await box(page)
      if (name === "buy") {
        const toggle = modal.locator(".fee-toggle")
        await expect(toggle).toHaveAttribute("aria-expanded", "false")
        await expect(modal.locator(".trade-lines")).toBeHidden()
        await toggle.focus()
        await page.keyboard.press("Space")
        await expect(toggle).toHaveText("Hide fees")
        const hitHeight = (await toggle.boundingBox())!.height
        expect(hitHeight).toBeGreaterThanOrEqual(width === 390 ? 44 : 24)
        await expect(modal.locator(".trade-lines")).toBeVisible()
        await expect(modal.locator(".trade-lines")).toContainText("Fee 2.5% ·0.00625 SOL")
        expect(await box(page)).toEqual(start)
        console.log(
          `Buy disclosure at ${width}px: closed/open height ${start.height}, CTA y ${start.buttonY}, hit height ${hitHeight}`,
        )
        await shot(page, "buy-fees-open")
        await page.keyboard.press("Enter")
        await expect(modal.locator(".trade-lines")).toBeHidden()
      }
      controls.reject = true
      await cta.click()
      await expect(modal.locator(".trade-status")).toContainText("Signature cancelled")
      expect(await box(page)).toEqual(start)
      await shot(page, name + "-error")
      controls.reject = false
      hold()
      controls.loseStatus = name === "offer"
      await cta.click()
      for (const [stage, label] of [
        ["sign", "Confirm in your wallet…"],
        ["send", "Sending…"],
        ["confirm", "Confirming on Solana…"],
      ] as const) {
        await expect(cta).toHaveText(label)
        expect(await box(page)).toEqual(start)
        if (stage === "confirm") {
          await page.keyboard.press("Escape")
          await modal.getByRole("button", { name: "Close" }).click()
          await expect(modal).toBeVisible()
        }
        await shot(page, name + "-" + stage)
        release[stage]()
      }
      await expect(modal.getByRole("button", { name: "Done" })).toBeVisible()
      expect(await box(page)).toEqual(start)
      const heading = (await modal.locator("h2").boundingBox())!
      const close = (await modal.getByRole("button", { name: "Close" }).boundingBox())!
      expect(heading.y >= close.y + close.height || heading.x + heading.width <= close.x).toBe(true)
      const confirmation = (await modal.getByRole("status").boundingBox())!
      expect(confirmation.y - heading.y - heading.height).toBeLessThanOrEqual(12)
      if (name === "buy")
        console.log(
          `Receipt at ${width}px: heading y ${heading.y}, close ends ${close.y + close.height}, confirmation gap ${confirmation.y - heading.y - heading.height}`,
        )
      await shot(page, name + "-done")
      await modal.getByRole("button", { name: "Done" }).click()
      open()
    }
    async function card(page: Page, tab: "Listings" | "Offers", name: string) {
      await profile(page, tab)
      const row = page
        .locator(tab === "Listings" ? "#p-listings li" : "#p-offers li")
        .filter({ hasText: asset(serial).name })
        .first()
      await expect(row).toBeVisible()
      expect(
        await row.locator(".prize-name").evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true)
      if (width === 390) {
        const columns = await row.evaluate((el) =>
          getComputedStyle(el.parentElement!).gridTemplateColumns.split(" "),
        )
        expect(columns).toHaveLength(2)
        expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      }
      await row.scrollIntoViewIfNeeded()
      await shot(page, "profile-" + name)
      return row
    }
    const longest = [...state.wallets.seller.serials, ...state.wallets.buyer.serials].sort(
      (a, b) => asset(b).name.length - asset(a).name.length,
    )[0]
    const nameSheet = await openCoin(holder, longest)
    await shot(holder, "long-detail")
    const action = nameSheet.locator(".coin-actions button:enabled").first()
    await action.click()
    const title = dialog(holder).locator(".trade-head h2")
    await expect(title.locator("span").last()).toHaveText("#" + pad(longest))
    expect(await title.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    const tailAligned = await title.evaluate((el) => {
      const name = el.firstChild as Text
      const word = document.createRange()
      word.setStart(name, name.data.trimEnd().lastIndexOf(" ") + 1)
      word.setEnd(name, name.length - 1)
      return (
        word.getBoundingClientRect().top === el.querySelector("span")!.getBoundingClientRect().top
      )
    })
    expect(tailAligned).toBe(true)
    await shot(holder, "long-title")
    await holder.keyboard.press("Escape")
    await holder.keyboard.press("Escape")
    await profile(holder, "Listings")
    await expect(holder.locator("#p-listings")).toContainText("Nothing listed")
    await shot(holder, "empty")
    let sheet = await openCoin(holder, serial)
    await sheet.getByRole("button", { name: "List for sale" }).click()
    const input = dialog(holder).getByRole("textbox", { name: "Price" })
    await expect(dialog(holder).locator(".trade-total")).toHaveText("You receive—")
    await expect(dialog(holder).locator(".trade-lines")).toContainText("Marketplace fee 2.5%")
    await expect(dialog(holder).locator(".sk")).toHaveCount(0)
    await shot(holder, "list-empty")
    await input.fill("123456.789")
    await expect(dialog(holder).locator(".trade-total")).toContainText("120,370.369275 SOL")
    await shot(holder, "large")
    await input.fill("0.25")
    await confirm(holder, "list")
    const listing = await card(holder, "Listings", "listings")
    await listing.getByRole("button", { name: "Edit price" }).click()
    await dialog(holder).getByRole("textbox", { name: "Price" }).fill("0.3")
    await confirm(holder, "edit")
    sheet = await openCoin(bidder, serial)
    await sheet.getByRole("button", { name: "Make offer" }).click()
    const bid = dialog(bidder).getByRole("textbox", { name: "Your offer" })
    await bid.fill("0.000000001")
    await expect(dialog(bidder).locator(".trade-total")).toContainText("0.000000001 SOL")
    await shot(bidder, "tiny")
    await bid.fill("0.25")
    await confirm(bidder, "offer")
    await card(bidder, "Offers", "made")
    const received = await card(holder, "Offers", "received")
    await received.getByRole("button", { name: "Accept", exact: true }).click()
    await confirm(holder, "accept")
    const coin = {
      asset: new PublicKey(state.wallets.buyer.assets[0]),
      collection: new PublicKey(state.collection),
    }
    await submit(
      seller,
      await client().list(
        seller.publicKey,
        coin,
        SOL / 4n,
        243_750_000n,
        (await chainTime()) + 3600,
      ),
    )
    sheet = await openCoin(holder, serial)
    await sheet.getByRole("button", { name: /Buy now/ }).click()
    await confirm(holder, "buy")
    expect(await owner(serial)).toBe(state.wallets.buyer.address)
    // Restore the browser history entry for this fixture's real settled draw.
    const draw = await (await holder.request.get("/api/assets/" + serial)).json()
    const settleSig = draw.history.find(
      (event: { kind: string }) => event.kind === "transfer",
    ).signature
    await holder.evaluate(
      ({ key, record }) => localStorage.setItem(key, JSON.stringify({ draws: [record] })),
      {
        key: `luster-inventory:${draw.pool}:${state.wallets.buyer.address}`,
        record: { serial, settleSig },
      },
    )
    await profile(holder, "Listings")
    await profileTab(holder, "Activity").click()
    await expect(holder.locator("#p-trades li").first()).toContainText("Bought")
    const note = holder.locator("#p-trades li").first().locator("small")
    expect(await note.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    console.log(
      `Activity at ${width}px:`,
      await note.innerText(),
      await note.evaluate((el) => [el.scrollWidth, el.clientWidth]),
    )
    await expect(holder.locator("#p-pulls .orders li")).toContainText(asset(serial).name)
    const lookup = await (await holder.request.get("/api/tx/" + settleSig)).json()
    expect(lookup.indexed).toBe(true)
    expect(lookup.event).toMatchObject({ signature: settleSig, kind: "settle", ok: true })
    expect(lookup.transfers).toEqual(
      expect.arrayContaining([expect.objectContaining({ serial, from: draw.pool })]),
    )
    await shot(holder, "profile-activity")
    await holder.context().close()
    await bidder.context().close()
  })
}
