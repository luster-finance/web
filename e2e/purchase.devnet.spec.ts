import { mkdirSync, writeFileSync } from "node:fs"

import { expect, test } from "@playwright/test"
import { PublicKey } from "@solana/web3.js"

import { clusters } from "../src/clusters"
import { drawPrice } from "../src/gacha/draw-price"
import { sol } from "../src/gacha/purchase-view"
import { signerCommand, signWithCommand } from "./signer-command"
import { injectWallet } from "./wallet"

// Real purchases on Solana Devnet through Gacha (/). Each one takes a coin from the shared pool, so this only runs
// when asked, with a test buyer whose key stays in another program:
//   DRAW_BUYER=<public address> DRAW_SIGNER='{"cwd":"...","command":["..."]}' BASE_URL=<site> \
//     bunx playwright test purchase.devnet --project=desktop-chromium
// The record names no key, no signer location and no RPC.
const {
  DRAW_BUYER: address,
  DRAW_SIGNER: setting,
  DRAW_OUT: out = "shots/purchase-devnet",
} = process.env
test.skip(!address || !setting, "set DRAW_BUYER and DRAW_SIGNER to buy on Devnet")

const price = drawPrice()!
const SLOTS_TO_SETTLE = 96

test("a declined signature sends nothing, and one approval then buys one coin", async ({
  page,
}) => {
  test.setTimeout(300_000)
  mkdirSync(out, { recursive: true })
  const signer = signerCommand(setting!)
  const buyer = new PublicKey(address!)
  const signatures = { asked: 0, given: 0 }
  let decline = true
  await injectWallet(page, {
    publicKey: buyer,
    async sign(unsigned) {
      signatures.asked++
      if (decline) throw new Error("User rejected the request.")
      const signed = await signWithCommand(signer, unsigned)
      signatures.given++
      return signed
    },
  })
  const read = async (method: string, params: unknown[]) => {
    const response = await fetch(clusters.devnet.rpc, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    })
    const { result } = (await response.json()) as { result?: { value: number } }
    if (!result) throw new Error(`Devnet did not answer ${method}`)
    return result.value
  }
  const balance = () => read("getBalance", [buyer.toBase58(), { commitment: "finalized" }])
  const sent: string[] = []
  page.on("request", (request) => {
    if (request.method() === "POST" && request.postData()?.includes('"sendTransaction"'))
      sent.push(new Date().toISOString())
  })

  await page.goto("/?lang=en&signer=injected")
  await page.locator(".account button").click()
  const action = page.locator("#m-action")
  const button = action.getByRole("button")
  const cost = action.locator(".network-cost dd")
  await expect(cost).toHaveText(/^≈[\d.]+ SOL$/)
  await expect(page.locator("#m-price")).toHaveText(sol(price))
  await button.click()
  await expect.poll(() => signatures.asked).toBe(1)
  await expect(action).toHaveAttribute("data-purchase-step", "ready")
  await expect(page.locator("#operation-notices").getByRole("status")).toContainText(
    "Luster runs on Solana Devnet.",
  )
  await expect(action.getByRole("status")).toBeEmpty()
  await expect(button).toHaveText("Draw now")
  expect(signatures).toEqual({ asked: 1, given: 0 })
  expect(sent).toHaveLength(0)

  decline = false
  const before = await balance()
  const times: Record<string, string> = {}
  const reached = async (stage: string) => {
    await expect(action).toHaveAttribute("data-purchase-step", stage, { timeout: 90_000 })
    times[stage] = new Date().toISOString()
  }
  await button.click()
  await reached("confirming")
  const shownCost = await cost.textContent()
  await reached("drawing")
  await page
    .getByRole("dialog", { name: "Open your pack" })
    .getByRole("button", { name: "Skip" })
    .click({ timeout: 120_000 })
  times.delivered = new Date().toISOString()
  const result = page.getByRole("dialog").filter({ has: page.locator(".result-card") })
  await result.getByText("Proof", { exact: true }).click()
  // The block value has about three minutes. Its line is only recorded: a busy provider leaves it unchecked.
  await expect(result.locator(".draw-checks .sk")).toHaveCount(0, { timeout: 120_000 })
  const checks = await result.locator(".draw-checks li > :last-child").allTextContents()
  await page.screenshot({ path: `${out}/result.png` })

  const saved = await page.evaluate(
    () =>
      Object.entries(localStorage)
        .filter(([key]) => key.startsWith("luster-draw:"))
        .map(([, value]) => JSON.parse(value).results[0])[0],
  )
  const settledIn = await page.evaluate(
    async ({ rpc, signature }) => {
      const response = await fetch(rpc, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getSignatureStatuses",
          params: [[signature], { searchTransactionHistory: true }],
        }),
      })
      return (await response.json()).result.value[0].slot as number
    },
    { rpc: clusters.devnet.rpc, signature: saved.signature },
  )
  await expect.poll(balance, { timeout: 60_000 }).toBeLessThan(before)
  const spent = before - (await balance())
  const slots = settledIn - saved.slot
  writeFileSync(
    `${out}/purchase.json`,
    JSON.stringify(
      {
        signatures,
        price,
        balance: { before, spent, besidesThePrice: spent - price, shownCost },
        slots: {
          purchase: saved.slot,
          settlement: settledIn,
          between: slots,
          limit: SLOTS_TO_SETTLE,
        },
        times,
        serial: saved.serial,
        ticket: saved.ticket,
        checks,
      },
      null,
      2,
    ),
  )
  expect(signatures).toEqual({ asked: 2, given: 1 })
  expect(sent).toHaveLength(1)
  expect(slots).toBeGreaterThan(0)
  expect(slots).toBeLessThan(SLOTS_TO_SETTLE)
})
