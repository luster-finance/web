import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as wait } from "node:timers/promises"

import { expect, type Page } from "@playwright/test"

import { clusters } from "../src/clusters"
import { drawPrice } from "../src/gacha/draw-price"
import { purchaseRecord, type PurchaseRecord } from "../src/gacha/purchase-record"
import { sol } from "../src/gacha/purchase-view"

const price = drawPrice()!
const SLOTS_TO_SETTLE = 96
const WIN_TIMEOUT_MS = 120_000
// Allow 600 ms per slot for the deadline and three 32-slot finality waits. Also budget the
// Worker's 30 s watch grace and three 7.5 s passes, and the browser's bounded reads and send.
const REFUND_TIMEOUT_MS = 250_000

type Outcome = "won" | "refunded"
export type PurchaseId = { signature: string; ticket: string }
/** `data-purchase-step` of the draw panel. */
type Stage = { step: string; at: string }
export type RefundTransaction = {
  transaction: { message: { accountKeys: { pubkey: string }[] } }
  meta: { err: unknown; preBalances: number[]; postBalances: number[]; fee: number } | null
}
type ReadRefundTransaction = (signature: string) => Promise<RefundTransaction | null>

async function refundCredit(read: ReadRefundTransaction, signature: string, buyer: string) {
  // Keep the final retry past Devnet RPC's 10-second rate-limit window, including Retry-After: 10.
  for (const delay of [0, 4_000, 11_000]) {
    if (delay) await wait(delay)
    const tx = await read(signature).catch(() => null)
    if (tx?.meta?.err !== null) continue
    const index = tx.transaction.message.accountKeys.findIndex(({ pubkey }) => pubkey === buyer)
    const before = tx.meta.preBalances[index]
    const after = tx.meta.postBalances[index]
    // The first account in the transaction message pays its fee.
    const feePaid = index === 0 ? tx.meta.fee : 0
    if (![before, after, feePaid].every(Number.isSafeInteger)) continue
    const walletDelta = after - before
    const returned = walletDelta + feePaid
    return { paid: price, returned, walletDelta, feePaid, beyondPrice: returned - price }
  }
  throw new Error("Could not verify the refund amount in the finalized transaction")
}

export function purchaseExpectation(value: string | undefined): Outcome {
  if (value === undefined || value === "won") return "won"
  if (value === "refund") return "refunded"
  throw new Error("DRAW_EXPECT must be won or refund")
}

export const purchaseTestTimeout = (expected: Outcome) =>
  expected === "won" ? 300_000 : REFUND_TIMEOUT_MS + 90_000

export function preparePurchaseOutput(out: string) {
  mkdirSync(out, { recursive: true })
  const previous = ["purchase.json", "purchase-failure.json", "result.png"].find((file) =>
    existsSync(join(out, file)),
  )
  if (previous) throw new Error(`DRAW_OUT already contains ${previous}; choose another directory`)
}

export async function recordPurchase({
  page,
  out,
  buyer,
  expected,
  approve,
  balance,
  settlementSlot,
  refundTransaction,
  signatures,
  purchase,
  verifySubmission,
}: {
  page: Page
  out: string
  buyer: string
  expected: Outcome
  approve: () => Promise<void>
  balance: () => Promise<number>
  settlementSlot: (signature: string) => Promise<number>
  refundTransaction: ReadRefundTransaction
  signatures: { asked: number; given: number }
  purchase: () => PurchaseId | undefined
  verifySubmission: () => Promise<void> | void
}) {
  const before = await balance()
  const stages: Stage[] = []
  const action = page.locator("#m-action")
  let shownCost = await action.locator(".network-cost dd").textContent()
  await page.exposeFunction("__lusterPurchaseStage", (stage: Stage, cost: string | null) => {
    if (stage.step === stages.at(-1)?.step) return
    if (stage.step === "confirming") shownCost = cost
    stages.push(stage)
  })
  // A finalized read can go straight from confirming to delivery. Keep observations in the test runner
  // so a page failure after signing cannot take the timeline with it.
  const observer = await action.evaluateHandle((element) => {
    const cost = element.querySelector(".network-cost dd")!
    const stage = (
      window as typeof window & {
        __lusterPurchaseStage: (stage: Stage, cost: string | null) => Promise<void>
      }
    ).__lusterPurchaseStage
    const observer = new MutationObserver(() => {
      void stage(
        { step: element.getAttribute("data-purchase-step") ?? "", at: new Date().toISOString() },
        cost.textContent,
      )
    })
    observer.observe(element, { attributeFilter: ["data-purchase-step"] })
    return observer
  })

  const write = (file: string, value: object) => {
    mkdirSync(out, { recursive: true })
    writeFileSync(`${out}/${file}`, JSON.stringify(value, null, 2))
  }
  const { key } = purchaseRecord(
    { getItem: () => null, setItem() {} },
    { program: clusters.devnet.programId, buyer },
  )
  const pack = page.getByRole("dialog", { name: "Open your pack" })
  const toast = page.locator(".operation-toast")
  const result = page.getByRole("dialog").filter({ has: page.locator(".result-card") })
  const refund = toast.getByText(/^[\d.]+ SOL returned$/)
  const refusal = toast.getByText(/You weren’t charged for the (?:earlier )?draw/)
  const pressed = Date.now()
  let outcome: Outcome | null = null
  let refundAmounts: Awaited<ReturnType<typeof refundCredit>> | null | undefined
  try {
    await approve()
    const limit = expected === "won" ? WIN_TIMEOUT_MS : REFUND_TIMEOUT_MS
    const left = () => Math.max(1, limit - (Date.now() - pressed))
    await expect(pack.or(refund).or(refusal).first()).toBeVisible({ timeout: left() })
    // The pack opens as soon as the purchase is sent, so what follows it tells how the purchase ended. The pack may
    // already have closed for a refund.
    await pack
      .getByRole("button", { name: "Skip" })
      .click({ timeout: 5_000 })
      .catch(() => {})
    await expect(result.or(refund).or(refusal).first()).toBeVisible({ timeout: left() })
    const ended = Date.now()
    outcome = (await result.isVisible()) ? "won" : (await refund.isVisible()) ? "refunded" : null
    expect(outcome, `Expected ${expected}, saw ${outcome ?? "a refused purchase"}`).toBe(expected)
    await verifySubmission()

    const id = purchase()
    if (!id) throw new Error("The approved purchase has no signature or ticket")
    const saved = await page.evaluate(
      ({ key, ticket }) => {
        const value = localStorage.getItem(key)
        if (!value) return null
        const record = JSON.parse(value) as PurchaseRecord
        return {
          result: record.results.find((row) => row.ticket === ticket),
          refund: record.refunds?.find((row) => row.ticket === ticket),
        }
      },
      { key, ticket: id.ticket },
    )
    const common = {
      outcome,
      signatures,
      price,
      purchaseSignature: id.signature,
      ticket: id.ticket,
      times: {
        pressed: new Date(pressed).toISOString(),
        confirming: stages.find(({ step }) => step === "confirming")?.at ?? null,
        drawing: stages.find(({ step }) => step === "drawing")?.at ?? null,
        refunding: stages.find(({ step }) => step === "refunding")?.at ?? null,
        refunded: outcome === "refunded" ? new Date(ended).toISOString() : null,
      },
    }
    if (outcome === "refunded") {
      await expect(toast.getByText(`${sol(price)} returned`, { exact: true })).toBeVisible()
      if (!saved?.refund?.signature)
        throw new Error("The browser has no saved refund with its transaction for this ticket")
      expect(saved.refund.paid).toBe(price)
      await expect(toast.getByRole("link", { name: "Transaction" })).toHaveAttribute(
        "href",
        new RegExp(`/tx/${saved.refund.signature}(?:\\?|$)`),
      )
      refundAmounts = null
      refundAmounts = await refundCredit(refundTransaction, saved.refund.signature, buyer)
      expect(
        refundAmounts.returned,
        "The refund credited less than the purchase price",
      ).toBeGreaterThanOrEqual(price)
      const report = {
        ...common,
        times: { ...common.times, delivered: null },
        refund: { ...refundAmounts, seconds: (ended - pressed) / 1_000 },
        balance: null,
        slots: null,
        serial: null,
        checks: null,
      }
      write("purchase.json", report)
      await page.screenshot({ path: `${out}/result.png` })
      return
    }

    const delivered = new Date(ended).toISOString()
    const proof = result.locator("details.proof")
    await expect(proof).toBeVisible()
    // In the mismatch case the page may already have opened Proof.
    if (!(await proof.evaluate((element) => (element as HTMLDetailsElement).open)))
      await proof.getByText("Proof", { exact: true }).click()
    // Record the block value check, even if neither provider could answer before the deadline.
    await expect(proof.locator(".draw-checks .sk")).toHaveCount(0, { timeout: 120_000 })
    const lines = proof.locator(".draw-checks li > :last-child")
    await expect(lines).toHaveCount(3)
    const checks = await lines.allTextContents()
    if (!saved?.result) throw new Error("The browser has no saved purchase for this ticket")
    await expect(proof.locator(".facts a")).toHaveAttribute(
      "href",
      new RegExp(`/address/${id.ticket}(?:\\?|$)`),
    )
    const settledIn = await settlementSlot(saved.result.signature)
    await expect.poll(balance, { timeout: 60_000 }).toBeLessThan(before)
    const spent = before - (await balance())
    const slots = settledIn - saved.result.slot
    expect(slots).toBeGreaterThan(0)
    expect(slots).toBeLessThan(SLOTS_TO_SETTLE)
    write("purchase.json", {
      ...common,
      times: { ...common.times, delivered },
      refund: null,
      balance: { before, spent, besidesThePrice: spent - price, shownCost },
      slots: {
        purchase: saved.result.slot,
        settlement: settledIn,
        between: slots,
        limit: SLOTS_TO_SETTLE,
      },
      serial: saved.result.serial,
      checks,
    })
    await page.screenshot({ path: `${out}/result.png` })
  } catch (error) {
    const id = purchase()
    if (id || signatures.given > 0)
      write("purchase-failure.json", {
        expected,
        outcome,
        signatures,
        purchaseSignature: id?.signature ?? null,
        ticket: id?.ticket ?? null,
        pressed: new Date(pressed).toISOString(),
        stages,
        ...(refundAmounts !== undefined && {
          refund: refundAmounts
            ? { status: "measured", ...refundAmounts }
            : { status: "unverified", paid: price },
        }),
      })
    throw error
  } finally {
    await observer.evaluate((observer) => observer.disconnect()).catch(() => {})
    await observer.dispose()
  }
}
