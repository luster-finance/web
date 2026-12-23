import { Buffer } from "buffer"

import { PublicKey } from "@solana/web3.js"

import { assetAddress, inventoryProgram, poolAddress } from "../../src/contracts/inventory-draw"
import { openSheet } from "../../src/edition/sheet"
import { browserPaidPurchase, finalizedEcvrfPurchase } from "../../src/gacha/paid-purchase"
import { SIZE } from "../../src/inventory/v3"
import { SOL_MINT } from "../../src/pay/quote"
import { h } from "../../src/ui"

const payment = { currency: SOL_MINT, amount: "120000" }
const price = { amount: "0.00012", unit: "SOL" }
const formattedPrice = `${price.amount} ${price.unit}`
const buyer = new PublicKey("6rTkqfj3MHiBt5Rtp9oSp76pVqd3yrq4os8RYJ3rkvTT")
const purchaseSignature = "2".repeat(88)
const settleSignature = "3".repeat(88)
const claimSignature = "4".repeat(88)

function approve(signal: AbortSignal) {
  const approval = Promise.withResolvers<boolean>()
  const choose = (value: boolean) => {
    approval.resolve(value)
    sheet.close()
  }
  const sheet = openSheet(
    "Simulated wallet approval",
    [
      h("p", {}, `Purchase price: ${formattedPrice}`),
      h(
        "button",
        { type: "button", className: "btn btn-primary", onclick: () => choose(true) },
        "Approve once",
      ),
      h(
        "button",
        { type: "button", className: "btn btn-secondary", onclick: () => choose(false) },
        "Cancel",
      ),
    ],
    {
      title: "Simulated wallet approval",
      // The answer is final: a tap on the draw button during the exit must not reopen this request.
      opener: null,
      onClose() {
        signal.removeEventListener("abort", dispose)
        approval.resolve(false)
      },
    },
  )
  const dispose = () => sheet.dispose()
  signal.addEventListener("abort", dispose, { once: true })
  return approval.promise
}

/** The preview synthesizes chain observations only. It never calls an RPC or wallet. */
export function fixedCheckoutFixture(refund: boolean, signal: AbortSignal) {
  const scope = {
    genesis: "fixed-checkout-pr-preview",
    program: inventoryProgram.toBase58(),
    pool: poolAddress.toBase58(),
    deployment: refund ? "fixture-refund" : "fixture-delivery",
    buyer: buyer.toBase58(),
  }
  const key = (ticket: string) => `luster-pr-preview:fixed-checkout:${ticket}`
  const flow = browserPaidPurchase(scope, {
    active: () => !signal.aborted,
    ticket: ({ nonce }) =>
      PublicKey.findProgramAddressSync(
        [
          Buffer.from("ticket"),
          poolAddress.toBuffer(),
          buyer.toBuffer(),
          Buffer.from(nonce, "hex"),
        ],
        inventoryProgram,
      )[0].toBase58(),
    async signPurchase(target) {
      if (!(await approve(signal))) throw new Error("Wallet cancelled")
      return {
        signature: purchaseSignature,
        lastValidBlockHeight: 500,
        async broadcast() {
          localStorage.setItem(key(target.ticket), String(Date.now()))
        },
      }
    },
    async read(target) {
      const submitted = localStorage.getItem(key(target.ticket))
      if (!submitted) return { status: "absent" }
      const elapsed = Date.now() - Number(submitted)
      const admission = {
        ...target,
        ...payment,
        signature: purchaseSignature,
        acceptedSlot: "100",
        deadlineSlot: "196",
      }
      const paid = { mint: payment.currency, amount: payment.amount }
      const position = 10
      const prize = assetAddress(position).toBase58()
      const candidate = { position, tier: 0, asset: prize, prize }
      const settlement =
        !refund && elapsed >= 3500
          ? {
              ...candidate,
              slot: 160,
              signature: settleSignature,
            }
          : null
      const refunded = refund && elapsed >= 4500
      const claimed = refunded && elapsed >= 8000
      const finalized = claimed
        ? 198
        : refunded || (refund && elapsed >= 2000)
          ? 196
          : settlement
            ? 160
            : 100
      return (
        (await finalizedEcvrfPurchase(
          {
            finalized: { slot: finalized },
            data: {
              id: target.ticket,
              pool: target.pool,
              buyer: target.buyer,
              requestId: target.nonce,
              requestSlot: 100,
              updatedSlot: refunded ? 196 : (settlement?.slot ?? 100),
              provider: "ecvrf",
              replayRule: "ecvrf-1",
              status: refunded ? "refunded" : settlement ? "settled" : "pending",
              payment: paid,
              asset: settlement?.asset ?? null,
              ecvrf: { admission, settlement, candidates: [candidate] },
              claim: refunded
                ? {
                    recipient: target.buyer,
                    payment: paid,
                    refunded: true,
                    slot: 198,
                    signature: claimSignature,
                  }
                : undefined,
            },
          },
          {
            async readEcvrfAdmissionState() {
              return { ticket: { state: refunded ? { refunded: {} } : { pending: {} }, claimed } }
            },
            async verifyEcvrfFinalizedDelivery() {
              return candidate
            },
          },
        )) ?? { status: "pending" }
      )
    },
  })
  return { flow, payment, price, poolBefore: SIZE, fixture: true }
}
