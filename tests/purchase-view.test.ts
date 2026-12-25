import { describe, expect, test } from "bun:test"

import { isScenario, scenarios } from "../scripts/pr-preview/purchase-scenarios"
import { drawPrice } from "../src/gacha/draw-price"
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
const own = (stage: string, more = {}) => ({ stage, paid: drawPrice()!, ...more })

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
    const { step, notice } = view({ own: own("a later stage") })
    expect(step).toBe("confirming")
    expect(notice).toBeNull()
  })

  test("two refusals ask the buyer to check, but only while the buyer could draw", () => {
    expect(view({ held: true }).step).toBe("unreadable")
    expect(view({ held: true, pool: "busy" }).step).toBe("busy")
  })
})

describe("what the buyer is told", () => {
  const refused = { kind: "refused" } as const
  const told = (state: Partial<PurchaseState>) => view(state).notice

  test("only a failure and a refund are told, and a cancelled signature is not", () => {
    const quiet = Object.entries(scenarios).filter(([, { state }]) => !told(state))
    expect(quiet.map(([name]) => name)).toEqual([
      "ready",
      "busy",
      "sold-out",
      "not-open",
      "paused",
      "checking",
      "wallet",
      "confirming",
      "drawing",
      "refunding",
      "cancelled",
      "preparing",
    ])
    expect(told({ pool: "busy", after: { kind: "cancelled" } })).toBeNull()
  })

  test("a refund says what the purchase paid and links to the money, whatever the pool does", () => {
    const after = { kind: "refunded", paid: 1_234_567_890, signature: "refund" } as const
    expect(told({ pool: "soldOut", after })).toEqual({
      about: "refunded",
      kind: "success",
      title: "1.23456789 SOL returned",
      detail: "The draw didn’t finish in time. Network costs aren’t refunded.",
      stays: true,
      signature: "refund",
    })
    expect(view({ own: own("refunding", { paid: 1_234_567_890 }) }).spoken).toContain(
      "Returning 1.23456789 SOL",
    )
  })

  test("a refusal waits to be closed, unless the buyer can draw again", () => {
    for (const state of [
      { pool: "busy" },
      { pool: "soldOut" },
      { intake: "paused" },
      { pool: "unreadable" },
      { held: true },
    ] as const)
      expect(told({ after: refused, ...state })).toEqual({
        about: "refused",
        kind: "info",
        title: "You weren’t charged for the draw",
        detail: "A network fee may have been charged.",
        stays: true,
      })
    expect(told({ after: refused })).toEqual({
      about: "refused",
      kind: "info",
      title: "You can draw now",
      detail: "You weren’t charged for the earlier draw. A network fee may have been charged.",
      stays: false,
    })
  })

  test("only what cannot be read before a purchase is an error", () => {
    expect(told({ pool: "unreadable" })).toMatchObject({ kind: "error", title: "Can’t check now" })
    expect(told({ own: own("drawing", { unread: true, signature: "buy" }) })).toMatchObject({
      kind: "info",
      title: "We can’t confirm the result yet",
      signature: "buy",
    })
  })

  test("a cancelled signature is only read out", () => {
    const { notice, spoken, label } = view({ after: { kind: "cancelled" } })
    expect({ notice, spoken, label }).toEqual({
      notice: null,
      spoken: "Signature cancelled. Nothing was sent.",
      label: "Draw now",
    })
  })
})

test("every state of the preview is translated into every language", () => {
  for (const [name, { state }] of Object.entries(scenarios)) {
    const { label, spoken, notice } = view(state)
    for (const locale of locales) {
      const texts = [label, spoken, notice?.title ?? "", notice?.detail ?? ""]
        .filter(Boolean)
        .map((text) => message(text, locale))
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

test("a wallet that did not sign is announced only in a persistent Devnet notice", () => {
  expect(purchaseView({ ...initialPurchase, after: { kind: "walletDidNotSign" } })).toMatchObject({
    spoken: "",
    notice: {
      kind: "info",
      stays: true,
      title: "You weren’t charged for the draw",
      detail:
        "Luster runs on Solana Devnet. If your wallet shows insufficient SOL, switch it to Devnet. If it has no Devnet option, sign in with email instead (this uses a separate account).",
    },
  })
})
