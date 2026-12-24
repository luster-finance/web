import { mkdirSync, writeFileSync } from "node:fs"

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
type Stage = { label: string; at: string }

export function purchaseExpectation(value: string | undefined): Outcome {
  if (value === undefined || value === "won") return "won"
  if (value === "refund") return "refunded"
  throw new Error("DRAW_EXPECT must be won or refund")
}

export const purchaseTestTimeout = (expected: Outcome) =>
  expected === "won" ? 300_000 : REFUND_TIMEOUT_MS + 90_000

export async function recordPurchase({
  page,
  out,
  buyer,
  expected,
  approve,
  balance,
  settlementSlot,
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
  signatures: { asked: number; given: number }
  purchase: () => PurchaseId | undefined
  verifySubmission: () => Promise<void> | void
}) {
  const before = await balance()
  const stages: Stage[] = []
  const action = page.locator("#m-action")
  let shownCost = await action.locator(".network-cost dd").textContent()
  await page.exposeFunction("__lusterPurchaseStage", (stage: Stage, cost: string | null) => {
    if (stage.label === stages.at(-1)?.label) return
    if (stage.label === "Checking purchase…") shownCost = cost
    stages.push(stage)
  })
  // A finalized read can go straight from confirming to delivery. Keep observations in the test runner
  // so a page failure after signing cannot take the timeline with it.
  const observer = await action.evaluateHandle((element) => {
    const button = element.querySelector("button")!
    const cost = element.querySelector(".network-cost dd")!
    const stage = (
      window as typeof window & {
        __lusterPurchaseStage: (stage: Stage, cost: string | null) => Promise<void>
      }
    ).__lusterPurchaseStage
    const observer = new MutationObserver(() => {
      void stage(
        { label: button.textContent?.trim() ?? "", at: new Date().toISOString() },
        cost.textContent,
      )
    })
    observer.observe(button, { childList: true, characterData: true, subtree: true })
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
  const refund = toast.getByText("The draw didn’t finish in time. Network costs aren’t refunded.", {
    exact: true,
  })
  const refusal = toast.getByText(/You weren’t charged for the (?:earlier )?draw/)
  const pressed = Date.now()
  let outcome: Outcome | null = null
  try {
    await approve()
    const limit = expected === "won" ? WIN_TIMEOUT_MS : REFUND_TIMEOUT_MS
    await expect(pack.or(refund).or(refusal).first()).toBeVisible({
      timeout: Math.max(1, limit - (Date.now() - pressed)),
    })
    const ended = Date.now()
    outcome = (await pack.isVisible()) ? "won" : (await refund.isVisible()) ? "refunded" : null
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
        confirming: stages.find(({ label }) => label === "Checking purchase…")?.at ?? null,
        drawing: stages.find(({ label }) => label === "Drawing your coin…")?.at ?? null,
        refunding: stages.find(({ label }) => label === "Refunding…")?.at ?? null,
        refunded: outcome === "refunded" ? new Date(ended).toISOString() : null,
      },
    }
    if (outcome === "refunded") {
      await expect(toast.getByText(`${sol(price)} returned`, { exact: true })).toBeVisible()
      if (!saved?.refund) throw new Error("The browser has no saved refund for this ticket")
      expect(saved.refund.paid).toBe(price)
      await expect(toast.getByRole("link", { name: "Transaction" })).toHaveAttribute(
        "href",
        new RegExp(`/tx/${saved.refund.signature}(?:\\?|$)`),
      )
      const report = {
        ...common,
        times: { ...common.times, delivered: null },
        refund: { paid: price, returned: saved.refund.paid, seconds: (ended - pressed) / 1_000 },
        balance: null,
        slots: null,
        serial: null,
        checks: null,
      }
      write("purchase.json", report)
      await page.screenshot({ path: `${out}/result.png` })
      return
    }

    await pack.getByRole("button", { name: "Skip" }).click()
    const delivered = new Date().toISOString()
    const result = page.getByRole("dialog").filter({ has: page.locator(".result-card") })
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
      })
    throw error
  } finally {
    await observer.evaluate((observer) => observer.disconnect()).catch(() => {})
    await observer.dispose()
  }
}
