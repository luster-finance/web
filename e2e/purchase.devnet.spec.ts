import { expect, test } from "@playwright/test"
import { PublicKey, Transaction } from "@solana/web3.js"
import bs58 from "bs58"

import { clusters, MAX_TRANSACTION_VERSION } from "../src/clusters"
import { drawPrice } from "../src/gacha/draw-price"
import { sol } from "../src/gacha/purchase-view"
import {
  preparePurchaseOutput,
  purchaseExpectation,
  purchaseTestTimeout,
  recordPurchase,
  type PurchaseId,
  type RefundTransaction,
} from "./purchase-evidence"
import { signerCommand, signWithCommand } from "./signer-command"
import { injectWallet } from "./wallet"

// Real purchases on Solana Devnet through Gacha (/). Each one takes a coin from the shared pool, so this only runs
// when asked, with a test buyer whose key stays in another program:
//   DRAW_BUYER=<public address> DRAW_SIGNER='{"cwd":"...","command":["..."]}' BASE_URL=<site> \
//     bunx playwright test purchase.devnet --project=desktop-chromium
// The record names no key, no signer location and no RPC.
const expected = purchaseExpectation(process.env.DRAW_EXPECT)
const {
  DRAW_BUYER: address,
  DRAW_SIGNER: setting,
  DRAW_OUT: out = "shots/purchase-devnet",
} = process.env
test.skip(!address || !setting, "set DRAW_BUYER and DRAW_SIGNER to buy on Devnet")

const price = drawPrice()!

test(`a declined signature sends nothing, and one approval ends as ${expected}`, async ({
  page,
}) => {
  test.setTimeout(purchaseTestTimeout(expected))
  preparePurchaseOutput(out)
  const signer = signerCommand(setting!)
  const buyer = new PublicKey(address!)
  const signatures = { asked: 0, given: 0 }
  let decline = true
  let purchase: PurchaseId | undefined
  await injectWallet(page, {
    publicKey: buyer,
    async sign(unsigned) {
      signatures.asked++
      if (decline) throw new Error("User rejected the request.")
      const signed = await signWithCommand(signer, unsigned)
      signatures.given++
      const transaction = Transaction.from(Buffer.from(signed, "base64"))
      const request = transaction.instructions.find(
        ({ programId }) => programId.toBase58() === clusters.devnet.programId,
      )
      const ticket = request?.keys[1]?.pubkey.toBase58()
      if (!ticket || !transaction.signature)
        throw new Error("The signed purchase has no ticket or signature")
      purchase = { ticket, signature: bs58.encode(transaction.signature) }
      return signed
    },
  })
  const read = async (method: string, params: unknown[]) => {
    const response = await fetch(clusters.devnet.rpc, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(10_000),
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
  const settlementSlot = (signature: string) =>
    page.evaluate(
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
          signal: AbortSignal.timeout(10_000),
        })
        return (await response.json()).result.value[0].slot as number
      },
      { rpc: clusters.devnet.rpc, signature },
    )
  await recordPurchase({
    page,
    out,
    buyer: buyer.toBase58(),
    expected,
    approve: () => button.click(),
    balance,
    settlementSlot,
    async refundTransaction(signature) {
      const response = await fetch(clusters.devnet.rpc, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getTransaction",
          params: [
            signature,
            {
              commitment: "finalized",
              encoding: "jsonParsed",
              maxSupportedTransactionVersion: MAX_TRANSACTION_VERSION,
            },
          ],
        }),
        signal: AbortSignal.timeout(4_000),
      })
      if (!response.ok) return null
      const { result } = (await response.json()) as { result?: RefundTransaction | null }
      return result ?? null
    },
    signatures,
    purchase: () => purchase,
    verifySubmission() {
      expect(signatures).toEqual({ asked: 2, given: 1 })
      expect(sent).toHaveLength(1)
    },
  })
})
