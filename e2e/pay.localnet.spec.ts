import { readFileSync } from "node:fs"

import { expect, test } from "@playwright/test"
import { Connection, Keypair, PublicKey } from "@solana/web3.js"

import { assetAddress, readPool, readReceipt } from "../src/contracts/inventory-draw"
import { decodeAsset } from "../worker/inventory/decode"
import { captureLocalOperation } from "./analytics-capture"
import { injectWallet } from "./wallet"

const fixture = process.env.PAY_LOCALNET_STATE
test.skip(!fixture, "start the final-ticket localnet fixture")
test("the last paid reservation survives a reload and settles without charging again", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(180_000)
  const state = JSON.parse(readFileSync(fixture!, "utf8"))
  expect(new URL(baseURL!).hostname).toBe("127.0.0.1")
  expect(new URL(state.rpc).hostname).toBe("127.0.0.1")
  const rpc = new Connection(state.rpc, "confirmed")
  expect(await rpc.getGenesisHash()).toBe(state.genesisHash)
  const buyer = Keypair.fromSecretKey(Uint8Array.from(state.wallets.buyer.secretKey))
  const treasury = new PublicKey(state.paymentTreasury)
  const before = await rpc.getBalance(treasury)
  const cap = await captureLocalOperation(page, state.rpc)
  await injectWallet(page, buyer)
  await page.goto("/?pay=1&lang=en&signer=injected")
  const stock = page.locator(".stock")
  await expect(stock).toHaveText("Paid stock 1 of 100")
  await page.getByRole("button", { name: "Connect wallet" }).click()
  const signed = page.waitForResponse(
    async (r) =>
      new URL(r.url()).pathname === "/api/pay/quote" && (await r.json()).payable === true,
  )
  await page.getByRole("button", { name: /and draw/ }).click()
  const { quote } = await (await signed).json()
  await expect.poll(async () => (await readPool(rpc))?.queue.length).toBe(100)
  const pending = (await readPool(rpc))!
  expect(pending.settled).toBe(99)
  const address = pending.queue[99]
  const receipt = (await readReceipt(rpc, address))!
  expect(receipt.buyer.equals(buyer.publicKey)).toBe(true)
  expect(receipt.amount.toString()).toBe(quote.amount)
  expect((await rpc.getBalance(treasury)) - before).toBe(Number(quote.amount))
  await expect(stock).toHaveText("Paid stock 0 of 100")
  await page.reload()
  await expect(stock).toHaveText("Paid stock 0 of 100")
  await page.getByRole("button", { name: "Connect wallet" }).click()
  await expect(page.getByRole("button", { name: /and draw/ })).toHaveCount(0)
  const retry = page.getByRole("button", { name: "Retry the same draw" })
  await expect(retry).toBeEnabled()
  expect(cap.operations).toEqual(["operation_start/paid_draw/on_chain"])
  process.kill(state.pid, "SIGUSR1")
  await retry.click()
  const result = page.getByRole("region", { name: "Draw result" })
  await expect(result).toBeVisible({ timeout: 90000 })
  const settled = (await readReceipt(rpc, address))!
  const serial = "#" + String(settled.serial).padStart(2, "0")
  await expect(result.locator("h3")).toContainText(serial)
  await page.getByText("Your paid draws").click()
  await expect(page.locator("#mine")).toContainText(serial)
  expect(await rpc.getBalance(treasury)).toBe(before + Number(quote.amount))
  expect((await readPool(rpc))?.settled).toBe(100)
  await expect
    .poll(() => cap.operations)
    .toEqual(["operation_start/paid_draw/on_chain", "operation_complete/paid_draw/on_chain"])
  await page.reload()
  await expect(stock).toHaveText("Paid stock 0 of 100")
  expect(cap.operations).toEqual([
    "operation_start/paid_draw/on_chain",
    "operation_complete/paid_draw/on_chain",
  ])
  const coin = await rpc.getAccountInfo(assetAddress(settled.serial))
  expect(decodeAsset(coin!.data).owner).toBe(buyer.publicKey.toBase58())
  console.log(
    `Receipt ${address.toBase58()}, coin ${serial}, charged ${quote.amount} lamports once`,
  )
})
