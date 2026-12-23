import { describe, expect, test } from "bun:test"

import { isScenario, drawPrice, scenarios } from "../scripts/pr-preview/purchase-scenarios"
import { blockCheck } from "../src/gacha/block-check"
import {
  aboutSol,
  initialPurchase,
  purchaseView,
  sol,
  type PurchaseState,
} from "../src/gacha/purchase-view"
import { message } from "../src/i18n/messages"
import { locales } from "../src/i18n/preferences"

const view = (state: Partial<PurchaseState>) =>
  purchaseView({ ...initialPurchase, cost: 1, ...state })
const own = (stage: string, more = {}) => ({ stage, paid: drawPrice, ...more })

describe("the purchase panel's priority", () => {
  // Each row wins over everything the rows below it can say.
  const rows: [string, Partial<PurchaseState>, string][] = [
    ["own purchase", { own: own("drawing") }, "drawing"],
    ["pool unreadable", { pool: "unreadable" }, "unreadable"],
    ["not set up", { pool: "notOpen" }, "notOpen"],
    ["sold out", { pool: "soldOut" }, "soldOut"],
    ["intake unreadable", { intake: "unreadable" }, "unreadable"],
    ["intake paused", { intake: "paused" }, "notOpen"],
    ["someone drawing", { pool: "busy" }, "busy"],
    ["cost unreadable", { cost: null }, "unreadable"],
    ["can draw", {}, "ready"],
  ]
  for (const [index, [name, state, step]] of rows.entries())
    test(`${name} wins over the rows below it`, () => {
      expect(view(state).step).toBe(step as never)
      for (const [, lower] of rows.slice(index + 1)) {
        // A row above may already use the same field; its own value is the one that counts.
        expect(view({ ...lower, ...state }).step).toBe(step as never)
      }
    })

  test("a stage this page does not know reads as waiting for the purchase, never as an ending", () => {
    const { step, description } = view({ own: own("a later stage") })
    expect(step).toBe("confirming")
    expect(description).toBe("Waiting for purchase confirmation.")
  })

  test("two refusals ask the buyer to check, but only while the buyer could draw", () => {
    expect(view({ held: true }).step).toBe("unreadable")
    expect(view({ held: true, pool: "busy" }).step).toBe("busy")
  })
})

describe("what stays below the button", () => {
  test("a cancelled or refunded purchase keeps its sentence when the pool is taken", () => {
    const cancelled = view({ pool: "busy", after: { kind: "cancelled" } })
    expect([cancelled.step, cancelled.description]).toEqual([
      "busy",
      "Signature cancelled. Nothing was sent.",
    ])
    const refunded = view({ pool: "soldOut", after: { kind: "refunded", paid: 1_234_567_890 } })
    expect(refunded.step).toBe("soldOut")
    expect(refunded.description).toStartWith("1.23456789 SOL was returned")
  })

  test("refund amounts are what the purchase paid", () => {
    expect(view({ own: own("refunding", { paid: 1_234_567_890 }) }).description).toContain(
      "Returning 1.23456789 SOL",
    )
  })

  test("a refusal replaces the usual sentence, except where it must say what is checked", () => {
    const after = { kind: "refused" } as const
    const refusal = "You weren’t charged for the draw, but a network fee may have been charged."
    expect(view({ after, pool: "busy" }).description).toBe(refusal)
    expect(view({ after, pool: "soldOut" }).description).toBe(refusal)
    expect(view({ after, pool: "notOpen" }).description).toBe(refusal)
    expect(view({ after, intake: "paused" }).description).toBe(refusal)
    expect(view({ after, pool: "unreadable" }).description).toBe("Can’t check now. " + refusal)
    expect(view({ after }).description).toBe("You can draw now. No payment was made earlier.")
  })
})

test("every state of the preview is translated into every language", () => {
  for (const [name, { state }] of Object.entries(scenarios)) {
    const { label, description } = view(state)
    for (const locale of locales) {
      const texts = [label, description].filter(Boolean).map((text) => message(text, locale))
      for (const text of texts) expect(text, `${name} ${locale}`).not.toMatch(/\{|purchase\./)
      if (locale !== "en")
        for (const text of texts) expect(text, `${name} ${locale}`).toMatch(/[^\x20-\x7e’…≈]/)
    }
  }
  expect(isScenario("toString")).toBe(false)
})

test("amounts are exact for a price and rounded to two digits for the network cost", () => {
  expect(sol(120_000)).toBe("0.00012 SOL")
  expect(sol(1_234_567_890)).toBe("1.23456789 SOL")
  expect(aboutSol(2_950_650)).toBe("≈0.003 SOL")
  expect(aboutSol(12_345_678)).toBe("≈0.012 SOL")
  expect(message(aboutSol(2_950_650), "ja")).toBe("約0.003 SOL")
})

test("only two equal answers confirm or contradict the saved block value", () => {
  expect(blockCheck("a", ["a", "a"])).toEqual({ kind: "matched" })
  expect(blockCheck("a", ["b", "b"])).toEqual({ kind: "mismatched", value: "b" })
  for (const answers of [
    [null, null],
    ["a", null],
    [null, "b"],
    ["b", null],
    ["a", "b"],
    ["b", "c"],
  ] as const)
    expect(blockCheck("a", answers)).toEqual({ kind: "unchecked" })
})
