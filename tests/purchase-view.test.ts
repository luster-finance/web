import { describe, expect, test } from "bun:test"

import { isScenario, scenarios } from "../scripts/pr-preview/purchase-scenarios"
import { watchDrawProof } from "../src/edition/proof-recheck"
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

test.each(["verified", "mismatch"] as const)(
  "reopening Proof after a temporary failure retries once and stops at %s",
  async (final) => {
    const proof = Object.assign(new EventTarget(), { open: false })
    const first = Promise.withResolvers<"unavailable">()
    const second = Promise.withResolvers<typeof final>()
    const results: string[] = []
    let requests = 0
    watchDrawProof(
      proof,
      () => (++requests === 1 ? first.promise : second.promise),
      (result) => results.push(result),
    )
    const toggle = (open: boolean) => {
      proof.open = open
      proof.dispatchEvent(new Event("toggle"))
    }
    const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

    toggle(true)
    toggle(false)
    toggle(true)
    expect(requests).toBe(1)

    first.reject(new Error("History unavailable"))
    await flush()
    expect(results).toEqual(["unavailable"])
    expect(requests).toBe(1)

    toggle(false)
    toggle(true)
    expect(requests).toBe(2)
    expect(results).toEqual(["unavailable", "checking"])
    toggle(false)
    toggle(true)
    expect(requests).toBe(2)
    second.resolve(final)
    await flush()
    expect(results.at(-1)).toBe(final)
    toggle(false)
    toggle(true)
    expect(requests).toBe(2)
  },
)

describe("the purchase panel's priority", () => {
  test("preparing, wallet approval, submission and settlement keep the same draw button", () => {
    const ready = view({})
    for (const stage of ["preparing", "wallet", "sent", "drawing", "refunding"]) {
      const purchase = view({ own: own(stage) })
      expect(purchase.label).toBe(ready.label)
      expect(purchase.look).toBe(ready.look)
    }
  })

  // Each row wins over everything the rows below it can say.
  const rows: [string, Partial<PurchaseState>, string][] = [
    ["own purchase", { own: own("drawing") }, "drawing"],
    ["sold out", { pool: "soldOut" }, "soldOut"],
    ["intake paused", { intake: "paused" }, "notOpen"],
    ["pool unreadable", { pool: "unreadable" }, "unreadable"],
    ["not set up", { pool: "notOpen" }, "notOpen"],
    ["intake unreadable", { intake: "unreadable" }, "unreadable"],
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

  test("a rejected quote tells the reason and offers a reload or another press without payment", () => {
    expect(view({ quoteIssue: "reload" })).toMatchObject({
      look: "draw",
      label: "Draw now",
      notice: { title: "This page is out of date", detail: "No payment was made." },
    })
    expect(view({ quoteIssue: "paused" })).toMatchObject({
      look: "draw",
      label: "Draw now",
      notice: {
        title: "Draws are paused because the network clock is behind.",
        detail: "You weren’t charged for the draw. Wait a moment, then draw again.",
      },
    })
  })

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
      detailWithoutRetry: "The draw didn’t finish in time. Network costs aren’t refunded.",
      stays: true,
      signature: "refund",
    })
    expect(view({ own: own("refunding", { paid: 1_234_567_890 }) }).notice?.title).toBe(
      "Returning 1.23456789 SOL",
    )
  })

  test("the refund amount and rent return explanation are shown together in every language", () => {
    const after = { kind: "refunded", paid: 1_234_567_890, signature: "refund" } as const
    const expected = {
      en: [
        "1.23456789 SOL returned",
        "The draw didn’t finish in time. Account rent is returned after this draw’s accounts are closed. You don’t need to do anything. Network fees still apply.",
      ],
      ja: [
        "1.23456789 SOLを返金しました",
        "時間内に抽選が終わりませんでした。保管料は、この抽選用のアカウントが閉じられた後に戻ります。あなたの操作は要りません。ネットワーク手数料は戻りません。",
      ],
      "zh-CN": [
        "已退还 1.23456789 SOL",
        "抽取未能按时完成。本次抽取所用的账户关闭后，将退还账户租金。您无需进行任何操作。网络手续费不退还。",
      ],
      ko: [
        "1.23456789 SOL을 환불했습니다",
        "제시간에 추첨이 끝나지 않았습니다. 이 추첨용 계정이 닫힌 뒤 계정 보관료가 반환됩니다. 별도의 조작은 필요하지 않습니다. 네트워크 수수료는 반환되지 않습니다.",
      ],
    }
    const notice = told({ after, rentReturns: true })!
    for (const locale of locales) {
      expect([message(notice.title, locale), message(notice.detail, locale)], locale).toEqual(
        expected[locale],
      )
    }
  })

  test("a confirmed purchase with no result offers only a recheck of the same purchase", () => {
    expect(view({ own: own("resultUnavailable", { unread: true, signature: "buy" }) })).toEqual({
      step: "resultUnknown",
      look: "draw",
      label: "Draw now",
      spoken: "",
      notice: {
        about: "resultUnavailable",
        kind: "info",
        title: "Purchase confirmed. Result unavailable.",
        detail: "Checking again won’t charge you.",
        stays: true,
        signature: "buy",
      },
    })
  })

  test("a refusal waits to be closed and offers another draw only if available", () => {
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
        detailWithoutRetry: "A network fee may have been charged.",
        stays: true,
      })
    expect(told({ after: refused })).toEqual({
      about: "refused",
      kind: "info",
      title: "You weren’t charged for the draw",
      detail: "A network fee may have been charged. You can draw again.",
      detailWithoutRetry: "A network fee may have been charged.",
      stays: true,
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

  test("a cancelled signature leaves the draw ready and quiet", () => {
    const { notice, label } = view({ after: { kind: "cancelled" } })
    expect({ notice, label }).toEqual({
      notice: null,
      label: "Draw now",
    })
    expect(view({ after: { kind: "walletCancelled" } }).spoken).toBe(
      "Wallet not connected. Nothing was sent.",
    )
  })
})

test("every state of the preview is translated into every language", () => {
  for (const [name, { state }] of Object.entries(scenarios)) {
    const { label, spoken, notice } = view(state)
    for (const locale of locales) {
      const texts = [label, spoken, notice?.title ?? "", notice?.detail ?? ""]
        .filter(Boolean)
        .map((text) => message(text, locale))
      for (const text of texts) expect(text, `${name} ${locale}`).not.toMatch(/\{|^purchase\./)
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
