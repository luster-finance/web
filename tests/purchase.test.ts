import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from "bun:test"

import {
  purchaseFlow,
  PURCHASE_READ_MS,
  READ_MS,
  SLOW_PURCHASE_READ_MS,
  type BuyOutcome,
  type DrawShortfall,
  type PurchaseEnd,
  type PurchaseRead,
  type PurchaseServices,
} from "../src/gacha/purchase"
import { RpcRateLimit } from "../src/gacha/purchase-rpc"
import { purchaseView, type PurchaseState } from "../src/gacha/purchase-view"

const settle = () => new Promise((resolve) => setImmediate(resolve))
async function pass(ms: number) {
  jest.advanceTimersByTime(ms)
  await settle()
}
let page: AbortController
afterEach(() => page.abort())

/** A promise stands for a read whose answer is still on its way. */
type Answer<T> = T | Error | Promise<T>
/** A purchase against services the test controls. `tick` ends the current background wait. */
function setup(
  start: Partial<PurchaseState> = {},
  connectWallet?: PurchaseServices<string>["connectWallet"],
) {
  page = new AbortController()
  const chain = { pool: "open", intake: "open", cost: 3_000_000, funded: true } as {
    funded: Answer<boolean | DrawShortfall | null> | (() => Promise<boolean | DrawShortfall | null>)
    pool: Answer<"open" | "busy" | "soldOut" | "notOpen">
    intake: Answer<"open" | "paused">
    cost: Answer<number>
  }
  const calls = { buy: 0, wallet: 0, purchase: 0, short: 0, conditions: 0, closed: 0, balance: 0 }
  /** Whether each cost read could repeat what a screen had read before. */
  const reuses: (boolean | undefined)[] = []
  const tab = { hidden: false, embedded: false }
  let quote: Promise<"ready" | "unprepared" | "paused" | "reload" | "limited"> =
    Promise.resolve("ready")
  let buying = Promise.withResolvers<BuyOutcome>()
  type Read = Extract<PurchaseRead<string>, { stage: string }> | PurchaseEnd<string>
  let purchase: Answer<Read> = { stage: "sent" }
  const read = <T>(value: Answer<T>): Promise<T> =>
    value instanceof Error ? Promise.reject(value) : Promise.resolve(value)
  const services: PurchaseServices<string> = {
    readPool() {
      calls.conditions++
      return read(chain.pool)
    },
    readIntake: () => read(chain.intake),
    readCost(reuse) {
      reuses.push(reuse)
      return read(chain.cost)
    },
    canPay() {
      calls.balance++
      const answer = chain.funded
      // A balance discarded by the service is also unreadable.
      return typeof answer === "function" ? answer() : read(answer)
    },
    connectWallet,
    embeddedSession: () => tab.embedded,
    async buy({ walletOpens, signed }) {
      calls.buy++
      buying = Promise.withResolvers()
      const offer = await quote
      if (offer !== "ready") return offer
      walletOpens()
      calls.wallet++
      const outcome = await buying.promise
      if (outcome === "sent" || outcome === "refused") signed("signature " + calls.buy)
      return outcome
    },
    async readPurchase() {
      calls.purchase++
      const answer = await read(purchase)
      return "stage" in answer ? answer : { ...answer, close: async () => void calls.closed++ }
    },
  }
  const states: PurchaseState[] = []
  const delivered: string[] = []
  const shortfalls: (DrawShortfall | undefined)[] = []
  let show = () => {}
  let wait = Promise.withResolvers<void>()
  let waited = 0
  const flow = purchaseFlow({
    services,
    price: 120_000,
    start,
    onChange: (state) => states.push(state),
    onDelivered(result, seen) {
      delivered.push(result)
      show = seen
    },
    onShort(shortfall) {
      calls.short++
      shortfalls.push(shortfall)
    },
    signal: page.signal,
    hidden: () => tab.hidden,
    sleep(ms) {
      waited = ms
      return wait.promise
    },
  })
  const view = () => purchaseView(states.at(-1)!)
  return {
    chain,
    calls,
    reuses,
    tab,
    delivered,
    shortfalls,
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
    async answer(outcome: BuyOutcome | Error) {
      if (outcome instanceof Error) buying.reject(outcome)
      else buying.resolve(outcome)
      await settle()
    },
    quotes(next: typeof quote) {
      quote = next
    },
    reads(next: Answer<Read>) {
      purchase = next
    },
    show: () => show(),
  }
}
const failure = new Error("Read failed")

describe("the cost another screen has just read", () => {
  test("answers only the read that opens the page", async () => {
    const p = setup()
    await settle()
    expect(p.reuses).toEqual([true])
    await p.tick()
    expect(p.reuses).toEqual([true, false])
  })

  test("is read anew on a press, after a cancellation and on Check again", async () => {
    const p = setup()
    await settle()
    p.reuses.length = 0
    await p.press()
    expect(p.reuses).toEqual([false])
    await p.answer("cancelled")
    await p.tick()
    await p.flow.check()
    expect(p.reuses.length).toBeGreaterThan(2)
    expect(p.reuses).not.toContain(true)
  })

  test("is read anew after a refusal and before the next signature", async () => {
    const p = setup()
    await settle()
    p.reuses.length = 0
    await p.press()
    p.chain.cost = 4_000_000
    await p.answer("refused")
    expect(p.reuses.length).toBeGreaterThan(1)
    expect(p.reuses).not.toContain(true)
    expect(p.state().cost).toBe(4_000_000)
    p.chain.cost = 5_000_000
    await p.press()
    expect(p.reuses).not.toContain(true)
    expect(p.state()).toMatchObject({ cost: 5_000_000, own: { stage: "wallet" } })
  })

  test("is not used once a purchase the page resumed has ended", async () => {
    const p = setup({ own: { stage: "sent", paid: 120_000 } })
    await settle()
    p.reads({ refunded: { paid: 120_000 } })
    await p.tick()
    await p.tick()
    expect(p.state().after?.kind).toBe("refunded")
    expect(p.reuses.length).toBeGreaterThan(0)
    expect(p.reuses).not.toContain(true)
  })
})

test("two presses while the last result is still being saved buy once", async () => {
  const p = setup({ own: { stage: "sent", paid: 120_000 } })
  const saved = Promise.withResolvers<boolean>()
  await settle()
  p.reads({ delivered: "coin", seen: () => saved.promise })
  await p.tick()
  expect(p.delivered).toEqual(["coin"])
  p.show()
  await p.press()
  await p.press()
  expect(p.calls.buy).toBe(0)
  saved.resolve(true)
  await settle()
  expect(p.calls).toMatchObject({ buy: 1, wallet: 1 })
})

test("checking a clock pause rereads the intake without buying or opening the wallet", async () => {
  const p = setup()
  await settle()
  p.quotes(Promise.resolve("paused"))
  await p.press()
  expect(p.state().quoteIssue).toBe("paused")
  const previous = p.calls.conditions
  p.chain.intake = "paused"
  await p.flow.check()
  expect(p.calls.conditions).toBeGreaterThan(previous)
  expect(p.state().quoteIssue).toBeUndefined()
  expect(p.view().step).toBe("notOpen")
  expect(p.calls).toMatchObject({ buy: 1, wallet: 0 })
  p.chain.intake = "open"
  await p.flow.check()
  expect(p.view().step).toBe("ready")
  await p.press()
  expect(p.state().quoteIssue).toBe("paused")
  expect(p.calls).toMatchObject({ buy: 2, wallet: 0 })
})

test("pressing again during a clock pause asks for a new quote, and an outdated page takes no press", async () => {
  const p = setup()
  await settle()
  p.quotes(Promise.resolve("paused"))
  await p.press()
  const previous = p.calls.conditions
  await p.press()
  expect(p.calls.conditions).toBeGreaterThan(previous)
  expect(p.state().quoteIssue).toBe("paused")
  p.quotes(Promise.resolve("reload"))
  await p.press()
  expect(p.view()).toMatchObject({ step: "reload", look: "draw", label: "Draw now" })
  await p.press()
  expect(p.calls).toMatchObject({ buy: 3, wallet: 0 })
})

for (const phase of ["conditions", "preparation"]) {
  test(`HTTP 429 during ${phase} recovers without another press`, async () => {
    jest.useFakeTimers()
    const clock = spyOn(performance, "now").mockReturnValue(0)
    try {
      const p = setup()
      await settle()
      if (phase === "conditions") p.chain.cost = new RpcRateLimit("1")
      else p.quotes(Promise.resolve("limited"))
      await p.press()
      if (phase === "conditions") {
        jest.advanceTimersByTime(1_000)
        await settle()
      }
      expect(p.view().step).toBe("unreadable")
      p.chain.cost = 3_000_000
      const reads = p.calls.conditions
      await p.tick()
      expect(p.view().step).toBe("unreadable")
      expect(p.calls.conditions).toBe(reads)
      clock.mockReturnValue(5_000)
      await p.tick()
      expect(p.view().step).toBe("ready")
      expect(p.calls.wallet).toBe(0)
    } finally {
      clock.mockRestore()
      jest.useRealTimers()
    }
  })
}

describe("a read that never answers", () => {
  const pausedPurchaseReads: ReturnType<typeof Promise.withResolvers<{ stage: string }>>[] = []

  function pausePurchaseRead() {
    const paused = Promise.withResolvers<{ stage: string }>()
    pausedPurchaseReads.push(paused)
    return paused.promise
  }

  beforeEach(() => void jest.useFakeTimers())
  afterEach(async () => {
    page.abort()
    for (const paused of pausedPurchaseReads.splice(0)) paused.resolve({ stage: "drawing" })
    await settle()
    jest.useRealTimers()
  })

  test("an expiring press keeps the previous signature timeout notice", async () => {
    const p = setup()
    await p.press()
    await p.answer("signatureTimeout")
    p.flow.noteExpiredPress()
    expect(p.view().notice?.about).toBe("signatureTimeout")

    const read = Promise.withResolvers<"open">()
    p.chain.pool = read.promise
    let expired = false
    const next = p.flow.draw(() => (expired ? "expired" : null))
    expired = true
    read.resolve("open")
    await next
    expect(p.view().notice?.about).toBe("signatureTimeout")
    expect(p.calls.wallet).toBe(1)
  })

  test.each([
    ["sold out", "soldOut"],
    ["unreadable", failure],
  ] as const)("wallet timeout omits retry when the fresh pool read is %s", async (_, pool) => {
    const p = setup()
    await p.press()
    p.chain.pool = pool
    await p.answer("signatureTimeout")
    expect(p.view().notice?.detail).not.toContain("You can draw again.")
    await p.tick()
    expect(p.view().notice?.detail).not.toContain("You can draw again.")
  })

  test.each([
    ["a buyer without an external wallet", true, "The purchase didn’t go through."],
    ["an external wallet", false, "Your wallet didn’t respond, so we stopped the purchase."],
  ])(
    "a timeout for %s offers a retry only while a fresh read confirms it",
    async (_, embedded, detail) => {
      const p = setup()
      p.tab.embedded = embedded
      await p.press()
      const fresh = Promise.withResolvers<"open">()
      p.chain.pool = fresh.promise
      await p.answer("signatureTimeout")
      expect(p.view()).toMatchObject({
        step: "ready",
        notice: {
          about: "signatureTimeout",
          title: "You weren’t charged for the draw",
          detail,
        },
      })
      fresh.resolve("open")
      await settle()
      await p.tick()
      expect(p.view().notice?.detail).toBe(detail + " You can draw again.")
      p.chain.pool = failure
      await p.tick()
      expect(p.view().notice?.detail).toBe(detail)
    },
  )

  test("Check again keeps the signature timeout notice and offers a retry once the pool opens", async () => {
    const p = setup()
    await p.press()
    await p.answer("signatureTimeout")
    p.chain.pool = failure
    await p.flow.check()
    expect(p.view()).toMatchObject({
      step: "unreadable",
      notice: { about: "signatureTimeout", title: "You weren’t charged for the draw" },
    })
    expect(p.view().notice?.detail).not.toContain("You can draw again.")
    p.chain.pool = "open"
    await p.flow.check()
    expect(p.view()).toMatchObject({ step: "ready", notice: { about: "signatureTimeout" } })
    expect(p.view().notice?.detail).toContain("You can draw again.")
    expect(p.calls.wallet).toBe(1)
  })

  test("of the pool, the intake or the cost ends as unreadable, and its late answer changes nothing", async () => {
    for (const [name, answer] of [
      ["pool", "open"],
      ["intake", "open"],
      ["cost", 3_000_000],
    ] as const) {
      const p = setup()
      await settle()
      const late = Promise.withResolvers<never>()
      Object.assign(p.chain, { [name]: late.promise })
      await p.press()
      // The page reads again on its own afterwards. That answer is another one.
      Object.assign(p.chain, { [name]: new Promise<never>(() => {}) })
      await pass(READ_MS - 1)
      expect(p.view().step).toBe("preparing")
      await pass(1)
      expect(p.view().step).toBe("unreadable")
      late.resolve(answer as never)
      await settle()
      expect(p.view().step).toBe("unreadable")
      expect(p.calls).toMatchObject({ buy: 0, wallet: 0 })
      page.abort()
    }
  })

  test("of the balance stops the purchase, even if it later says there was enough", async () => {
    const p = setup()
    await settle()
    const late = Promise.withResolvers<boolean>()
    p.chain.funded = late.promise
    await p.press()
    await pass(READ_MS - 1)
    expect(p.calls.buy).toBe(0)
    await pass(1)
    expect(p.view().notice?.about).toBe("unreadable")
    late.resolve(true)
    await settle()
    expect(p.view().notice?.about).toBe("unreadable")
    expect(p.calls).toMatchObject({ balance: 1, short: 0, buy: 0, wallet: 0 })
  })

  test("the second balance read shares the original deadline", async () => {
    const p = setup()
    const first = Promise.withResolvers<boolean>()
    p.chain.funded = () => (p.calls.balance === 1 ? first.promise : new Promise(() => {}))
    await p.press()
    await pass(READ_MS - 1_000)
    first.reject(failure)
    await settle()
    await pass(700)
    expect(p.calls.balance).toBe(2)
    await pass(299)
    expect(p.view().step).toBe("preparing")
    await pass(1)
    expect(p.view().notice?.about).toBe("unreadable")
    expect(p.calls).toMatchObject({ short: 0, buy: 0, wallet: 0 })
  })

  test("does not start a balance retry once the shared deadline passes", async () => {
    const p = setup()
    const first = Promise.withResolvers<boolean>()
    p.chain.funded = () => (p.calls.balance === 1 ? first.promise : Promise.resolve(true))
    await p.press()
    await pass(READ_MS - 1)
    first.reject(failure)
    await settle()
    await pass(1)
    expect(p.view().notice?.about).toBe("unreadable")
    await pass(700)
    expect(p.calls).toMatchObject({ balance: 1, short: 0, buy: 0, wallet: 0 })
  })

  test("after Check again or in the background does not stop the next read", async () => {
    const p = setup()
    await settle()
    p.chain.pool = new Promise<never>(() => {})
    await p.press()
    await pass(READ_MS)
    void p.flow.check()
    await pass(READ_MS)
    expect(p.view().step).toBe("unreadable")
    await p.tick()
    await pass(READ_MS)
    p.chain.pool = "open"
    await p.tick()
    expect(p.view().step).toBe("ready")
  })

  test("of a sent purchase offers to check again with its link, and the next answer goes on", async () => {
    const p = setup({ own: { stage: "sent", paid: 120_000, signature: "saved" } })
    await settle()
    p.reads(pausePurchaseRead())
    await p.tick()
    await pass(PURCHASE_READ_MS)
    // One failed read says nothing yet, as with any other failure.
    expect(p.view().step).toBe("confirming")
    await p.tick()
    await pass(PURCHASE_READ_MS)
    expect(p.view()).toMatchObject({
      step: "resultUnknown",
      notice: { about: "unread", signature: "saved" },
    })
    void p.flow.check()
    expect(p.view().step).toBe("checkingResult")
    await settle()
    await pass(SLOW_PURCHASE_READ_MS)
    expect(p.view().step).toBe("resultUnknown")
    p.reads({ stage: "drawing" })
    await p.tick()
    expect(p.view().step).toBe("drawing")
    expect(p.calls).toMatchObject({ buy: 0, wallet: 0 })
  })

  test("of a sent purchase that is only slow still arrives, once the buyer has been told", async () => {
    const p = setup({ own: { stage: "sent", paid: 120_000, signature: "saved" } })
    await settle()
    p.reads(failure)
    await p.tick()
    await p.tick()
    expect(p.view().step).toBe("resultUnknown")
    const slow = Promise.withResolvers<PurchaseEnd<string>>()
    p.reads(slow.promise)
    await p.tick()
    // Longer than the first reads get. Every read starts over, so a slow line would never finish within that.
    await pass(PURCHASE_READ_MS * 2)
    slow.resolve({ delivered: "coin" })
    await settle()
    expect(p.delivered).toEqual(["coin"])
  })

  test("of a sent purchase neither ends it nor replaces a newer answer once it comes late", async () => {
    const p = setup({ own: { stage: "sent", paid: 120_000, signature: "saved" } })
    await settle()
    const late = Promise.withResolvers<PurchaseEnd<string>>()
    p.reads(late.promise)
    await p.tick()
    await pass(PURCHASE_READ_MS)
    p.reads({ stage: "drawing" })
    await p.tick()
    late.resolve({ delivered: "late" })
    await settle()
    expect(p.view().step).toBe("drawing")
    expect(p.delivered).toEqual([])
    expect(p.calls.closed).toBe(0)
    p.reads({ delivered: "coin" })
    await p.tick()
    expect(p.delivered).toEqual(["coin"])
    expect(p.calls.closed).toBe(1)
  })

  test("one outstanding timed-out read does not slow alternating refund checks", async () => {
    const p = setup({ own: { stage: "refunding", paid: 120_000 } })
    await settle()
    p.reads(pausePurchaseRead())
    await p.tick()
    await pass(PURCHASE_READ_MS)
    const intervals = []
    for (let pair = 0; pair < 7; pair++) {
      for (const reply of [{ stage: "drawing" }, failure]) {
        p.reads(reply)
        await p.tick()
        intervals.push(p.waited())
      }
    }
    expect(intervals).toEqual(Array(14).fill(2_500))
    expect(p.calls).toMatchObject({ buy: 0, wallet: 0, closed: 0 })
  })

  test.each([
    { pattern: "alternating with drawing", latest: 65_000 },
    { pattern: "following two failures and drawing", latest: 32_500 },
  ])("receives a slow refund $pattern by $latest ms", async ({ pattern, latest }) => {
    page = new AbortController()
    const paid = 120_000
    let reads = 0
    let closed = 0
    let state: PurchaseState | undefined
    purchaseFlow({
      price: paid,
      start: { own: { stage: "refunding", paid, signature: "saved", ticket: "ticket" } },
      signal: page.signal,
      onChange: (next) => (state = next),
      onDelivered: () => {
        throw new Error("Unexpected delivery")
      },
      onShort: () => {
        throw new Error("Unexpected payment check")
      },
      services: {
        readPool: async () => "open",
        readIntake: async () => "open",
        readCost: async () => 1,
        canPay: async () => {
          throw new Error("Unexpected balance check")
        },
        embeddedSession: () => false,
        buy: async () => {
          throw new Error("Unexpected purchase")
        },
        async readPurchase() {
          reads++
          if (pattern === "alternating with drawing") {
            if (reads % 2 === 0) return { stage: "drawing" }
          } else {
            if (reads <= 2) throw failure
            if (reads === 3) return { stage: "drawing" }
          }
          await new Promise<void>((resolve) => setTimeout(resolve, 20_000))
          return { refunded: { paid }, close: async () => void closed++ }
        },
      },
    })
    try {
      await settle()
      for (let elapsed = 0; elapsed < latest; elapsed += 500) await pass(500)
      expect(state?.after).toMatchObject({ kind: "refunded", paid })
      expect(closed).toBe(1)
    } finally {
      page.abort()
      await pass(60_000)
    }
  })

  test("refund checks restore the backoff when late failures are still pending", async () => {
    page = new AbortController()
    const paid = 120_000
    let reads = 0
    let pending = 0
    let peak = 0
    let closed = 0
    const waits: number[] = []
    const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
    purchaseFlow({
      price: paid,
      start: { own: { stage: "refunding", paid, signature: "saved", ticket: "ticket" } },
      signal: page.signal,
      onChange() {},
      onDelivered() {},
      onShort() {},
      sleep(ms) {
        if (!closed) waits.push(ms)
        return sleep(ms)
      },
      services: {
        readPool: async () => "open",
        readIntake: async () => "open",
        readCost: async () => 1,
        canPay: async () => true,
        embeddedSession: () => false,
        buy: async () => {
          throw new Error("Unexpected purchase")
        },
        async readPurchase() {
          reads++
          if (reads <= 5) throw failure
          if (reads === 6) return { stage: "drawing" }
          if (reads <= 10) {
            peak = Math.max(peak, ++pending)
            await sleep(200_000)
            pending--
            throw failure
          }
          return { refunded: { paid }, close: async () => void closed++ }
        },
      },
    })
    try {
      await settle()
      for (let elapsed = 0; elapsed < 640_000; elapsed += 500) await pass(500)
      expect([closed, pending]).toEqual([1, 0])
      expect(peak).toBeLessThanOrEqual(3)
      // The first expiry leaves one read pending. Each later expiry leaves at least two.
      expect(waits.slice(6)).toEqual([2_500, 60_000, 60_000, 60_000])
    } finally {
      page.abort()
      await pass(200_000)
    }
  })

  test("refund checks keep their backoff until enough timed-out reads settle", async () => {
    const p = setup({ own: { stage: "refunding", paid: 120_000 } })
    const late = [0, 1, 2].map(() => Promise.withResolvers<PurchaseEnd<string>>())
    await settle()
    for (const read of late.slice(0, 2)) {
      p.reads(read.promise)
      await p.tick()
      await pass(PURCHASE_READ_MS)
    }
    expect(p.waited()).toBe(5_000)
    p.reads(late[2]!.promise)
    await p.tick()
    await pass(SLOW_PURCHASE_READ_MS - 1)
    expect(p.waited()).toBe(5_000)
    await pass(1)
    expect(p.waited()).toBe(10_000)
    p.reads({ stage: "drawing" })
    await p.tick()
    expect(p.waited()).toBe(10_000)

    const returning = p.state()
    late[0]!.resolve({ refunded: { paid: 999 } })
    late[1]!.reject(failure)
    await settle()
    expect(p.state()).toBe(returning)
    p.reads(failure)
    await p.tick()
    expect(p.waited()).toBe(2_500)

    const slowRead = Promise.withResolvers<PurchaseEnd<string>>()
    p.reads(slowRead.promise)
    await p.tick()
    const beforeTimeout = p.state()
    await pass(SLOW_PURCHASE_READ_MS - 1)
    expect(p.state()).toBe(beforeTimeout)
    await pass(1)
    expect(p.state()).not.toBe(beforeTimeout)

    p.reads({ stage: "refunding" })
    await p.tick()
    expect(p.waited()).toBe(2_500)
    const shortRead = Promise.withResolvers<PurchaseEnd<string>>()
    p.reads(shortRead.promise)
    await p.tick()
    const beforeResetTimeout = p.state()
    await pass(PURCHASE_READ_MS - 1)
    expect(p.state()).toBe(beforeResetTimeout)
    await pass(1)
    expect(p.state()).not.toBe(beforeResetTimeout)

    const beforeLeaving = p.state()
    const reads = p.calls.purchase
    page.abort()
    late[2]!.resolve({ delivered: "late coin" })
    slowRead.resolve({ refunded: { paid: 999 } })
    shortRead.reject(failure)
    p.flow.resume()
    await p.tick()
    expect(p.state()).toBe(beforeLeaving)
    expect(p.delivered).toEqual([])
    expect(p.calls).toMatchObject({ buy: 0, wallet: 0, purchase: reads, closed: 0 })
  })

  test("a restored purchase keeps its backoff while two reads from the old watch remain", async () => {
    const saved = { stage: "sent", paid: 120_000, ticket: "ticket", signature: "saved" }
    const refunding = { stage: "refunding" }
    const drawing = { stage: "drawing", paid: 999 }
    const delivery = Promise.withResolvers<PurchaseEnd<string>>()
    const rejected = Promise.withResolvers<PurchaseEnd<string>>()
    try {
      const previous = setup({ own: saved })
      await settle()
      previous.reads(refunding)
      await previous.tick()
      for (const read of [delivery, rejected]) {
        previous.reads(read.promise)
        await previous.tick()
        await pass(PURCHASE_READ_MS)
      }
      expect(previous.waited()).toBe(5_000)
      const previousState = previous.state()
      page.abort()

      const restored = setup({ own: saved })
      await settle()
      restored.reads(refunding)
      await restored.tick()
      restored.reads(failure)
      await restored.tick()
      expect(restored.waited()).toBe(2_500)
      await restored.tick()
      expect(restored.waited()).toBe(5_000)
      restored.reads(drawing)
      await restored.tick()
      expect(restored.waited()).toBe(5_000)
      expect(restored.state().own).toMatchObject({ ...saved, stage: "refunding" })

      delivery.resolve({ delivered: "late coin" })
      await settle()
      restored.reads(failure)
      await restored.tick()
      expect(restored.waited()).toBe(2_500)

      const restoredState = restored.state()
      rejected.reject(failure)
      await settle()
      expect(previous.state()).toBe(previousState)
      expect(restored.state()).toBe(restoredState)
      for (const watch of [previous, restored]) {
        expect(watch.delivered).toEqual([])
        expect(watch.calls).toMatchObject({ buy: 0, wallet: 0, closed: 0 })
      }
    } finally {
      page.abort()
      delivery.resolve({ delivered: "late coin" })
      rejected.resolve({ delivered: "late coin" })
      await settle()
    }
  })

  test("the buyer can take any time to approve in the wallet", async () => {
    const p = setup()
    await p.press()
    await pass(60 * 60_000)
    expect(p.view().step).toBe("wallet")
    await p.answer("sent")
    expect(p.state().own).toMatchObject({ stage: "sent", signature: "signature 1" })
  })
})

describe("a hidden tab", () => {
  test("stops reading whether the buyer can draw, and reads once at once when it is back", async () => {
    const p = setup()
    await settle()
    const before = p.calls.conditions
    p.tab.hidden = true
    for (let i = 0; i < 3; i++) await p.tick()
    expect(p.calls.conditions).toBe(before)
    p.chain.pool = "busy"
    p.tab.hidden = false
    p.flow.resume()
    await settle()
    expect(p.calls.conditions).toBe(before + 1)
    expect(p.view().step).toBe("busy")
  })

  test("still follows a purchase to its end", async () => {
    const p = setup()
    await p.press()
    await p.answer("sent")
    p.tab.hidden = true
    const before = p.calls.purchase
    await p.tick()
    expect(p.calls.purchase).toBe(before + 1)
    p.reads({ delivered: "coin" })
    await p.tick()
    expect(p.delivered).toEqual(["coin"])
  })
})

describe("a press", () => {
  test("an expired connection shows the purchase notice once and asks for no quote", async () => {
    const finished = Promise.withResolvers<"cancelled">()
    const tab = setup({}, (walletOpens) => {
      walletOpens()
      return finished.promise
    })
    let expired = false
    const draw = tab.flow.draw(() => (expired ? "expired" : null))
    await settle()
    expect(tab.state().own?.stage).toBe("wallet")
    expired = true
    finished.resolve("cancelled")
    await draw
    expect(tab.calls.buy).toBe(0)
    expect(tab.view().notice).toMatchObject({ title: "Can’t check now" })
    await tab.tick()
    expect(tab.view().notice).toMatchObject({ title: "Can’t check now" })
  })

  test("a press that expires while the wallet is open still tells the buyer about Devnet", async () => {
    const p = setup()
    let expired = false
    void p.flow.draw(() => (expired ? "expired" : null))
    await settle()
    expect(p.state().own?.stage).toBe("wallet")
    expired = true
    await p.answer("walletDidNotSign")
    expect(p.view().notice?.about).toBe("walletDidNotSign")
  })

  test("checks first and opens the wallet only when the buyer can draw", async () => {
    const p = setup()
    await settle()
    p.chain.cost = 3_100_000
    await p.press()
    expect(p.steps().slice(-2)).toEqual(["preparing", "wallet"])
    expect(p.state().cost).toBe(3_100_000)
    expect(p.calls).toMatchObject({ balance: 1, buy: 1 })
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
      if (step === "busy") expect(p.view().notice?.about).toBe("busy")
      else if (step !== "unreadable") expect(p.view().notice).toBeNull()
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

  test("passes the one-lamport shortfall from the purchase check without opening the wallet", async () => {
    const p = setup()
    await settle()
    p.chain.funded = { balance: 3_499_999, required: 3_500_000 }
    await p.press()
    expect(p.shortfalls).toEqual([{ balance: 3_499_999, required: 3_500_000 }])
    expect(p.calls).toMatchObject({ balance: 1, buy: 0, wallet: 0 })
  })

  describe("when the balance is unreadable", () => {
    beforeEach(() => void jest.useFakeTimers())
    afterEach(() => void jest.useRealTimers())

    for (const unknown of [new RpcRateLimit("1"), null]) {
      test(`a missing balance (${unknown?.message ?? "discarded read"}) stops before the quote`, async () => {
        const p = setup()
        p.chain.funded = unknown
        await p.press()
        await pass(1_000)
        expect(p.view().notice).toEqual({
          about: "unreadable",
          kind: "error",
          title: "Can’t check now",
          detail: "You weren’t charged for the draw.",
          stays: true,
        })
        expect(p.view().step).toBe("ready")
        expect(p.calls).toMatchObject({ balance: 2, short: 0, buy: 0, wallet: 0 })
        p.chain.funded = true
        await p.press()
        expect(p.calls).toMatchObject({ balance: 3, short: 0, buy: 1, wallet: 1 })
      })
    }

    test("one HTTP 429 on the balance recovers in the same press", async () => {
      const p = setup()
      p.chain.funded = async () => {
        if (p.calls.balance === 1) throw new RpcRateLimit("1")
        return true
      }
      await p.press()
      await pass(1_000)
      expect(p.view().step).toBe("wallet")
      expect(p.calls).toMatchObject({ balance: 2, short: 0, buy: 1, wallet: 1 })
    })

    for (const [first, second] of [
      [new RpcRateLimit("1"), failure],
      [new RpcRateLimit("1"), null],
      [failure, new RpcRateLimit("1")],
      [null, new RpcRateLimit("1")],
    ] as const)
      test(`reads it twice at most: ${first?.message ?? "discarded"}, then ${second?.message ?? "discarded"}`, async () => {
        const p = setup()
        p.chain.funded = async () => {
          const answer = p.calls.balance === 1 ? first : second
          if (answer) throw answer
          return answer
        }
        await p.press()
        await pass(1_000)
        expect(p.view().notice?.about).toBe("unreadable")
        await pass(READ_MS)
        expect(p.calls).toMatchObject({ balance: 2, short: 0, buy: 0, wallet: 0 })
      })

    test("stops at once if Retry-After does not fit", async () => {
      const p = setup()
      p.chain.funded = new RpcRateLimit("20")
      await p.press()
      expect(p.view().notice?.about).toBe("unreadable")
      await pass(20_000)
      expect(p.calls).toMatchObject({ balance: 1, short: 0, buy: 0, wallet: 0 })
    })

    test("leaving while HTTP 429 waits starts no other read", async () => {
      const p = setup()
      p.chain.funded = new RpcRateLimit("1")
      await p.press()
      page.abort()
      await pass(READ_MS)
      expect(p.calls).toMatchObject({ balance: 1, short: 0, buy: 0, wallet: 0 })
    })

    test("stays in preparation while the balance retry waits and opens Add SOL if short", async () => {
      const p = setup()
      p.chain.funded = async () => {
        if (p.calls.balance === 1) throw failure
        return false
      }
      await p.press()
      await pass(699)
      expect(p.calls).toMatchObject({ balance: 1, short: 0, buy: 0, wallet: 0 })
      expect(p.view().step).toBe("preparing")
      await p.press()
      expect(p.calls.balance).toBe(1)
      await pass(1)
      expect(p.calls).toMatchObject({ balance: 2, short: 1, buy: 0, wallet: 0 })
      expect(p.view().step).toBe("ready")
    })

    test("a press that expires during the balance read asks for neither SOL nor a quote", async () => {
      for (const answer of [null, false, true]) {
        const p = setup()
        p.chain.funded = async () => (p.calls.balance === 1 ? null : answer)
        let expired = false
        void p.flow.draw(() => (expired ? "expired" : null))
        await settle()
        expect(p.view().step).toBe("preparing")
        expired = true
        await pass(700)
        expect(p.state()).toMatchObject({ own: null, after: { kind: "expiredPress" } })
        expect(p.calls).toMatchObject({ balance: 2, short: 0, buy: 0, wallet: 0 })
        page.abort()
      }
    })

    test("a buyer who changes during the balance read gets no notice, SOL sheet or quote", async () => {
      for (const answer of [null, false, true]) {
        const p = setup()
        p.chain.funded = async () => (p.calls.balance === 1 ? null : answer)
        let changed = false
        void p.flow.draw(() => (changed ? "differentAccount" : null))
        await settle()
        expect(p.view().step).toBe("preparing")
        changed = true
        await pass(700)
        expect(p.state()).toMatchObject({ own: null, after: null })
        expect(p.view()).toMatchObject({ step: "ready", notice: null })
        expect(p.calls).toMatchObject({ balance: 2, short: 0, buy: 0, wallet: 0 })
        page.abort()
      }
    })

    test("Check again clears the notice of an expired press once the pool can be read", async () => {
      const p = setup()
      await settle()
      p.flow.noteExpiredPress()
      expect(p.view().notice?.title).toBe("Can’t check now")
      p.chain.pool = failure
      await p.tick()
      await p.tick()
      expect(p.view().step).toBe("unreadable")
      p.chain.pool = "open"
      await p.flow.check()
      expect(p.view()).toMatchObject({ step: "ready", notice: null })
      expect(p.calls).toMatchObject({ balance: 0, buy: 0, wallet: 0 })
    })

    test("Check again clears the earlier preparation error once the pool can be read", async () => {
      const p = setup()
      p.chain.funded = null
      await p.press()
      await pass(700)
      expect(p.view().notice?.title).toBe("Can’t check now")
      p.chain.pool = failure
      await p.tick()
      await p.tick()
      expect(p.view().step).toBe("unreadable")
      p.chain.pool = "open"
      await p.flow.check()
      expect(p.view()).toMatchObject({ step: "ready", notice: null })
      expect(p.calls).toMatchObject({ balance: 2, short: 0, buy: 0, wallet: 0 })
    })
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

  test.each([
    ["pool", "open"],
    ["intake", "open"],
    ["cost", 3_000_000],
  ] as const)("Draw now can sign after an unreadable %s recovers", async (field, value) => {
    const p = setup()
    await settle()
    p.chain[field] = failure
    await p.tick()
    await p.tick()
    expect(p.view().step).toBe("unreadable")
    Object.assign(p.chain, { [field]: value })
    expect(p.calls).toMatchObject({ buy: 0, wallet: 0 })
    await Promise.all([p.press(), p.press()])
    expect(p.calls).toMatchObject({ buy: 1, wallet: 1 })
  })

  test("Draw now answers without opening the wallet when conditions remain unreadable", async () => {
    const p = setup({ pool: "unreadable" })
    p.chain.pool = failure
    await p.press()
    expect(p.view()).toMatchObject({ step: "unreadable", notice: { title: "Can’t check now" } })
    expect(p.calls).toMatchObject({ buy: 0, wallet: 0 })
  })

  test("Draw now retries a missing quote with no extra signature request", async () => {
    const p = setup()
    p.quotes(Promise.resolve("unprepared"))
    await p.press()
    expect(p.state().held).toBe(true)
    p.quotes(Promise.resolve("ready"))
    await p.tick()
    expect(p.calls).toMatchObject({ buy: 1, wallet: 0 })
    await Promise.all([p.press(), p.press()])
    expect(p.calls).toMatchObject({ buy: 2, wallet: 1 })
  })

  test("a cancelled signature leaves the draw ready, with nothing to tell", async () => {
    const p = setup()
    await p.press()
    await p.answer("cancelled")
    expect(p.view()).toMatchObject({
      step: "ready",
      notice: null,
    })
  })

  test("Check again reads the pool without bringing back an earlier Devnet notice", async () => {
    const p = setup()
    await p.press()
    await p.answer("walletDidNotSign")
    p.chain.pool = failure
    await p.tick()
    await p.tick()
    expect(p.view()).toMatchObject({
      step: "unreadable",
      notice: { about: "walletDidNotSign", kind: "info" },
    })

    p.chain.pool = "open"
    await p.flow.check()
    await p.tick()
    expect(p.view()).toMatchObject({ step: "ready", notice: null })
    expect(p.calls.wallet).toBe(1)

    await p.press()
    await p.answer("walletDidNotSign")
    expect(p.view().notice?.about).toBe("walletDidNotSign")
    expect(p.calls.wallet).toBe(2)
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
      expect(p.state().after).toEqual({ kind: "refused", reason: "send" })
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
    expect(p.view().notice?.title).toBe("You weren’t charged for the draw")
    expect(p.calls.buy).toBe(1)
  })

  test("twice in a row checks and tells the buyer they can draw again without a new signature", async () => {
    const p = setup()
    for (let i = 0; i < 2; i++) {
      await p.press()
      await p.answer("refused")
    }
    expect(p.view().step).toBe("unreadable")
    await p.tick()
    expect(p.view().step).toBe("unreadable")
    await Promise.all([p.press(), p.press()])
    expect(p.view().step).toBe("ready")
    expect(p.view().notice?.detail).toContain("You can draw again.")
    expect(p.calls).toMatchObject({ buy: 2, wallet: 2 })
  })

  test("counts when only a later read can tell", async () => {
    const p = setup()
    await p.press()
    p.reads(failure)
    await p.answer(new Error("Connection lost"))
    p.reads({ refused: true })
    await p.tick()
    expect(p.view().notice?.title).toBe("You weren’t charged for the draw")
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
    expect(p.view().notice?.title).toBe("You weren’t charged for the draw")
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
        embeddedSession: () => false,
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
  for (const [label, unread] of [
    ["failed", failure],
    ["result-unavailable", { stage: "resultUnavailable", unread: true }],
  ] as const) {
    test(`refund checks keep their pace when ${label} reads alternate with old snapshots`, async () => {
      const p = setup({ own: { stage: "refunding", paid: 120_000 } })
      const intervals: number[] = []
      await settle()
      for (let pair = 0; pair < 7; pair++) {
        for (const reply of [unread, { stage: "drawing", paid: 999 }]) {
          p.reads(reply)
          await p.tick()
          intervals.push(p.waited())
          expect(p.view()).toMatchObject({
            step: "refunding",
            notice: { title: "Returning 0.00012 SOL" },
          })
        }
      }
      expect(p.calls).toMatchObject({ buy: 0, wallet: 0, purchase: 15, closed: 0 })
      expect(intervals).toEqual(Array(14).fill(2_500))
    })
  }

  test("refund checks keep their ordinary pace on valid reads and back off on consecutive failures", async () => {
    const p = setup({ own: { stage: "refunding", paid: 120_000 } })
    await settle()
    const intervals = []
    for (const reply of [{ stage: "refunding" }, { stage: "drawing" }, { stage: "refunding" }]) {
      p.reads(reply)
      await p.tick()
      intervals.push(p.waited())
    }
    expect(intervals).toEqual([2_500, 2_500, 2_500])
    intervals.length = 0
    p.reads(failure)
    for (let i = 0; i < 7; i++) {
      await p.tick()
      intervals.push(p.waited())
    }
    expect(intervals).toEqual([2_500, 5_000, 10_000, 20_000, 40_000, 60_000, 60_000])
  })

  const endings: [string, PurchaseEnd<string>][] = [
    ["a refund", { refunded: { paid: 120_000 } }],
    ["a delivery", { delivered: "coin" }],
    ["a refusal", { refused: true }],
  ]
  for (const [label, ending] of endings) {
    test(`purchase checks stop after ${label}`, async () => {
      const p = setup({ own: { stage: "refused" in ending ? "sent" : "refunding", paid: 120_000 } })
      const pending = Promise.withResolvers<PurchaseEnd<string>>()
      await settle()
      p.reads(pending.promise)
      await p.tick()
      // Waking the watcher while it still waits for a read cannot start a second one.
      p.flow.resume()
      p.flow.resume()
      await settle()
      expect(p.calls.purchase).toBe(2)
      pending.resolve(ending)
      await settle()
      for (let i = 0; i < 3; i++) await p.tick()
      expect(p.state().own).toBeNull()
      expect(p.delivered).toEqual("delivered" in ending ? [ending.delivered] : [])
      if ("refunded" in ending)
        expect(p.state().after).toEqual({ kind: "refunded", paid: 120_000, signature: undefined })
      if ("refused" in ending) expect(p.state().after).toEqual({ kind: "refused", reason: "chain" })
      expect(p.calls).toMatchObject({ buy: 0, wallet: 0, purchase: 2, closed: 1 })
    })
  }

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
      notice: { title: "Returning 1.23456789 SOL" },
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

  test("a refund without a known payout never links the purchase instead", async () => {
    const p = setup({ own: { stage: "sent", paid: 120_000, signature: "purchase" } })
    p.reads({ refunded: { paid: 120_000 } })
    await settle()
    await p.tick()
    const { notice } = p.view()
    expect(notice).toMatchObject({ about: "refunded", title: "0.00012 SOL returned" })
    expect(notice?.signature).toBeUndefined()
  })

  test("an expired press preserves the amount and link of a restored refund", async () => {
    const p = setup({ own: { stage: "sent", paid: 120_000, signature: "purchase" } })
    p.reads({ refunded: { paid: 120_000, signature: "refund" } })
    await settle()
    await p.tick()
    expect(p.view().notice).toMatchObject({
      about: "refunded",
      title: "0.00012 SOL returned",
      signature: "refund",
    })
    p.flow.noteExpiredPress()
    expect(p.view().notice).toMatchObject({
      about: "refunded",
      title: "0.00012 SOL returned",
      signature: "refund",
    })
    expect(p.calls.buy).toBe(0)
  })

  test("a refund is still told after the buyer checks again, whatever the check finds", async () => {
    const p = setup({ own: { stage: "sent", paid: 120_000, signature: "purchase" } })
    p.reads({ refunded: { paid: 120_000, signature: "refund" } })
    p.chain.pool = failure
    await settle()
    for (let i = 0; i < 3; i++) await p.tick()
    expect(p.view().step).toBe("unreadable")
    const told = { title: "0.00012 SOL returned", signature: "refund" }
    for (const cost of [3_000_000, failure]) {
      p.chain.cost = cost
      await p.flow.check()
      expect(p.view()).toMatchObject({ step: "unreadable", notice: told })
    }
    // And the draw comes back by itself, with a cost the chain reports again.
    p.chain.pool = "open"
    p.chain.cost = 3_000_000
    await p.tick()
    expect(p.view()).toMatchObject({ step: "ready", notice: told })
    expect(p.state().cost).toBe(3_000_000)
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
    expect(p.view().notice?.title).toBe("Returning 1.23456789 SOL")
    p.reads(failure)
    await p.tick()
    expect(p.waited()).toBe(2_500)
    await p.tick()
    expect(p.waited()).toBe(5_000)
    expect(p.view().notice).toMatchObject({ about: "refunding", title: "Returning 1.23456789 SOL" })
    expect(p.calls.buy).toBe(0)
  })
})
