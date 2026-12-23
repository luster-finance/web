import { afterEach, describe, expect, test } from "bun:test"

import { purchaseFlow, type PurchaseRead, type PurchaseServices } from "../src/gacha/purchase"
import { purchaseView, type PurchaseState } from "../src/gacha/purchase-view"

const settle = () => new Promise((resolve) => setImmediate(resolve))
let page: AbortController
afterEach(() => page.abort())

/** A purchase against services the test controls. `tick` ends the current background wait. */
function setup(start: Partial<PurchaseState> = {}) {
  page = new AbortController()
  const chain = { pool: "open", intake: "open", cost: 3_000_000, funded: true } as {
    funded: boolean | Error
    pool: "open" | "busy" | "soldOut" | "notOpen" | Error
    intake: "open" | "paused" | Error
    cost: number | Error
  }
  const calls = { buy: 0, wallet: 0, purchase: 0, short: 0 }
  let quote: Promise<"ready" | "unprepared"> = Promise.resolve("ready")
  let buying = Promise.withResolvers<"sent" | "cancelled" | "refused">()
  let purchase: PurchaseRead<string> | Error = { stage: "sent" }
  const read = <T>(value: T | Error) =>
    value instanceof Error ? Promise.reject(value) : Promise.resolve(value)
  const services: PurchaseServices<string> = {
    readPool: () => read(chain.pool),
    readIntake: () => read(chain.intake),
    readCost: () => read(chain.cost),
    canPay: () => read(chain.funded),
    async buy({ walletOpens, signed }) {
      calls.buy++
      buying = Promise.withResolvers()
      if ((await quote) === "unprepared") return "unprepared"
      walletOpens()
      calls.wallet++
      const outcome = await buying.promise
      if (outcome !== "cancelled") signed("signature " + calls.buy)
      return outcome
    },
    readPurchase() {
      calls.purchase++
      return read(purchase)
    },
  }
  const states: PurchaseState[] = []
  const delivered: string[] = []
  let wait = Promise.withResolvers<void>()
  let waited = 0
  const flow = purchaseFlow({
    services,
    price: 120_000,
    start,
    onChange: (state) => states.push(state),
    onDelivered: (result) => delivered.push(result),
    onShort: () => calls.short++,
    signal: page.signal,
    sleep(ms) {
      waited = ms
      return wait.promise
    },
  })
  const view = () => purchaseView(states.at(-1)!)
  return {
    chain,
    calls,
    delivered,
    flow,
    view,
    steps: () => states.map((state) => purchaseView(state).step),
    state: () => states.at(-1)!,
    waited: () => waited,
    async tick() {
      const done = wait
      wait = Promise.withResolvers()
      done.resolve()
      await settle()
    },
    async press() {
      void flow.draw()
      await settle()
    },
    async answer(outcome: "sent" | "cancelled" | "refused" | Error) {
      if (outcome instanceof Error) buying.reject(outcome)
      else buying.resolve(outcome)
      await settle()
    },
    quotes(next: Promise<"ready" | "unprepared">) {
      quote = next
    },
    reads(next: PurchaseRead<string> | Error) {
      purchase = next
    },
  }
}
const failure = new Error("Read failed")

describe("a press", () => {
  test("checks first and opens the wallet only when the buyer can draw", async () => {
    const p = setup()
    await settle()
    p.chain.cost = 3_100_000
    await p.press()
    expect(p.steps().slice(-2)).toEqual(["preparing", "wallet"])
    expect(p.state().cost).toBe(3_100_000)
    expect(p.calls.buy).toBe(1)
    await p.flow.draw()
    expect(p.calls.buy).toBe(1)
  })

  test("never opens the wallet when the pool, the intake or the cost says no", async () => {
    const cases = [
      [{ pool: "busy" }, "busy"],
      [{ pool: "soldOut" }, "soldOut"],
      [{ pool: "notOpen" }, "notOpen"],
      [{ intake: "paused" }, "notOpen"],
      [{ pool: failure }, "unreadable"],
      [{ intake: failure }, "unreadable"],
      [{ cost: failure }, "unreadable"],
    ] as const
    for (const [change, step] of cases) {
      const p = setup()
      await settle()
      Object.assign(p.chain, change)
      await p.press()
      expect(p.view().step).toBe(step)
      if (step !== "unreadable") expect(p.view().notice).toBeNull()
      expect(p.calls.buy).toBe(0)
      page.abort()
    }
  })

  test("without enough SOL asks for it instead of opening the wallet", async () => {
    const p = setup()
    await settle()
    p.chain.funded = false
    await p.press()
    expect(p.calls).toMatchObject({ short: 1, buy: 0, wallet: 0 })
    expect(p.view().step).toBe("ready")
    // Whether the buyer can draw comes first: more SOL would not help with a taken pool.
    p.chain.pool = "busy"
    await p.press()
    expect(p.view().step).toBe("busy")
    expect(p.calls.short).toBe(1)
  })

  test("goes on when the balance cannot be read", async () => {
    const p = setup()
    await settle()
    p.chain.funded = failure
    await p.press()
    expect(p.calls).toMatchObject({ short: 0, buy: 1, wallet: 1 })
  })

  test("says to confirm in the wallet only when the wallet opens", async () => {
    const p = setup()
    const quote = Promise.withResolvers<"ready">()
    p.quotes(quote.promise)
    await p.press()
    expect(p.calls).toMatchObject({ buy: 1, wallet: 0 })
    expect(p.view().step).toBe("preparing")
    quote.resolve("ready")
    await settle()
    expect(p.view().step).toBe("wallet")
    expect(p.calls.wallet).toBe(1)
  })

  test("without a quote it asks to check again and stays there until the buyer does", async () => {
    const p = setup()
    await settle()
    p.quotes(Promise.resolve("unprepared"))
    await p.press()
    expect(p.view()).toMatchObject({
      step: "unreadable",
      notice: { title: "Can’t check now" },
    })
    await p.tick()
    await p.tick()
    expect(p.view().step).toBe("unreadable")
    await p.flow.check()
    expect(p.view().step).toBe("ready")
    expect(p.calls).toMatchObject({ buy: 1, wallet: 0 })
    expect(p.steps()).not.toContain("wallet")
  })

  test("a cancelled signature leaves the draw ready, with nothing to tell", async () => {
    const p = setup()
    await p.press()
    await p.answer("cancelled")
    expect(p.view()).toMatchObject({
      step: "ready",
      notice: null,
      spoken: "Signature cancelled. Nothing was sent.",
    })
  })
})

describe("a refused purchase", () => {
  test("goes where the pool is now, without a new signature", async () => {
    const cases = [
      ["busy", "busy"],
      ["open", "ready"],
      ["soldOut", "soldOut"],
      ["notOpen", "notOpen"],
      [failure, "unreadable"],
    ] as const
    for (const [pool, step] of cases) {
      const p = setup()
      await p.press()
      p.chain.pool = pool
      await p.answer("refused")
      expect(p.view().step).toBe(step)
      expect(p.state().after).toEqual({ kind: "refused" })
      expect(p.calls.buy).toBe(1)
      page.abort()
    }
  })

  test("becomes drawable again without a press and without opening the wallet", async () => {
    const p = setup()
    await p.press()
    p.chain.pool = "busy"
    await p.answer("refused")
    p.chain.pool = "open"
    await p.tick()
    expect(p.view().notice?.title).toBe("You can draw now")
    expect(p.calls.buy).toBe(1)
  })

  test("twice in a row waits for the buyer to check", async () => {
    const p = setup()
    for (let i = 0; i < 2; i++) {
      await p.press()
      await p.answer("refused")
    }
    expect(p.view().step).toBe("unreadable")
    await p.tick()
    expect(p.view().step).toBe("unreadable")
    await p.flow.check()
    expect(p.view().step).toBe("ready")
    expect(p.calls.buy).toBe(2)
  })

  test("counts when only a later read can tell", async () => {
    const p = setup()
    await p.press()
    p.reads(failure)
    await p.answer(new Error("Connection lost"))
    p.reads({ refused: true })
    await p.tick()
    expect(p.view().notice?.title).toBe("You can draw now")
    await p.press()
    await p.answer("refused")
    expect(p.view().step).toBe("unreadable")
    expect(p.calls.wallet).toBe(2)
  })

  test("is not counted when the purchase never arrived, and does not end a run either", async () => {
    const p = setup()
    await p.press()
    await p.answer("refused")
    await p.press()
    p.reads({ notReceived: true })
    await p.answer("sent")
    expect(p.view().notice?.title).toBe("You can draw now")
    await p.press()
    await p.answer("refused")
    expect(p.view().step).toBe("unreadable")
  })
})

describe("reads in the background", () => {
  test("one failure keeps the page, two say it cannot tell, and waits grow", async () => {
    const p = setup()
    await settle()
    p.chain.pool = failure
    await p.tick()
    expect(p.view().step).toBe("ready")
    const first = p.waited()
    await p.tick()
    expect(p.view().step).toBe("unreadable")
    await p.tick()
    expect(p.waited()).toBeGreaterThan(first)
    p.chain.pool = "open"
    await p.tick()
    expect(p.view().step).toBe("ready")
    expect(p.waited()).toBe(first)
  })

  test("an unreadable cost leaves no old amount behind", async () => {
    const p = setup()
    await settle()
    expect(p.state().cost).toBe(3_000_000)
    p.chain.cost = failure
    await p.tick()
    await p.tick()
    expect(p.state().cost).toBeNull()
    expect(p.view().step).toBe("unreadable")
    p.chain.pool = "busy"
    await p.tick()
    expect(p.view().step).toBe("busy")
    expect(p.state().cost).toBeNull()
  })

  test("another buyer's draw or a paused intake ends by itself, without the wallet", async () => {
    for (const [blocked, step] of [
      [{ pool: "busy" }, "busy"],
      [{ intake: "paused" }, "notOpen"],
      [{ pool: "notOpen" }, "notOpen"],
    ] as const) {
      const p = setup()
      Object.assign(p.chain, blocked)
      await settle()
      await p.tick()
      expect(p.view().step).toBe(step)
      Object.assign(p.chain, { pool: "open", intake: "open" })
      await p.tick()
      expect(p.view().step).toBe("ready")
      expect(p.calls.buy).toBe(0)
      page.abort()
    }
  })

  test("an answer that left before a press cannot replace what the press found", async () => {
    const late = Promise.withResolvers<"soldOut">()
    page = new AbortController()
    const states: PurchaseState[] = []
    let reads = 0
    const flow = purchaseFlow<string>({
      services: {
        readPool: () => (reads++ ? Promise.resolve("open") : late.promise),
        readIntake: () => Promise.resolve("open"),
        readCost: () => Promise.resolve(1),
        canPay: () => Promise.resolve(true),
        buy: () => Promise.resolve("cancelled"),
        readPurchase: () => Promise.reject(failure),
      },
      price: 1,
      onChange: (state) => states.push(state),
      onDelivered: () => {},
      onShort: () => {},
      signal: page.signal,
      sleep: () => new Promise(() => {}),
    })
    await flow.draw()
    late.resolve("soldOut")
    await settle()
    // The next background read would hide it, so no state may ever have shown the old answer.
    expect(states.map(({ pool }) => pool)).not.toContain("soldOut")
  })
})

describe("after the purchase", () => {
  test("follows the stages to the coin", async () => {
    const p = setup()
    await p.press()
    await p.answer("sent")
    expect(p.view().step).toBe("confirming")
    p.reads({ stage: "drawing" })
    await p.tick()
    expect(p.view()).toMatchObject({ step: "drawing", notice: null })
    p.reads({ delivered: "coin" })
    await p.tick()
    expect(p.delivered).toEqual(["coin"])
    expect(p.view().step).toBe("ready")
  })

  test("a refund says what the purchase paid and keeps its cost", async () => {
    const p = setup()
    await p.press()
    await p.answer("sent")
    // The page's price is 0.00012 SOL; this purchase paid another amount.
    p.reads({ stage: "refunding", paid: 1_234_567_890 })
    await p.tick()
    expect(p.view()).toMatchObject({
      step: "refunding",
      spoken: "The draw didn’t finish in time. Returning 1.23456789 SOL to you.",
    })
    p.reads({ refunded: { paid: 1_234_567_890, signature: "refund" } })
    p.chain.cost = 9_000_000
    await p.tick()
    await p.tick()
    expect(p.view()).toMatchObject({
      step: "ready",
      notice: {
        title: "1.23456789 SOL returned",
        signature: "refund",
      },
    })
    expect(p.state().cost).toBe(3_000_000)
    expect(p.delivered).toEqual([])
  })

  test("an unknown result is only read again, with no new signature", async () => {
    const p = setup()
    await p.press()
    p.reads(failure)
    await p.answer(new Error("Connection lost"))
    expect(p.view()).toMatchObject({
      step: "resultUnknown",
      notice: { about: "unread", signature: undefined },
    })
    await p.tick()
    expect(p.view().step).toBe("resultUnknown")
    const before = p.calls.purchase
    void p.flow.check()
    expect(p.view().step).toBe("checkingResult")
    await settle()
    expect(p.view().step).toBe("resultUnknown")
    expect(p.calls.purchase).toBe(before + 1)
    p.reads({ stage: "drawing" })
    await p.tick()
    expect(p.view().step).toBe("drawing")
    await p.flow.draw()
    expect(p.calls.buy).toBe(1)
  })

  test("a saved purchase resumes at its stage without the wallet", async () => {
    const p = setup({ own: { stage: "sent", paid: 120_000, signature: "saved" } })
    expect(p.view()).toMatchObject({ step: "confirming", notice: null })
    await settle()
    p.reads({ stage: "drawing", paid: 1_234_567_890 })
    await p.tick()
    expect(p.view()).toMatchObject({ step: "drawing", notice: null })
    // A later read without the amount keeps the one already known.
    p.reads({ stage: "refunding" })
    await p.tick()
    expect(p.view().spoken).toContain("Returning 1.23456789 SOL")
    p.reads(failure)
    await p.tick()
    await p.tick()
    expect(p.view().notice).toMatchObject({ about: "unread", signature: "saved" })
    expect(p.calls.buy).toBe(0)
  })
})
