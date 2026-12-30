import { afterEach, beforeEach, expect, jest, mock, test } from "bun:test"

import type { PurchaseServices } from "../../src/gacha/purchase"
import type { Aftermath, PurchaseState } from "../../src/gacha/purchase-view"

type Toast = Parameters<typeof import("../../src/toast").showToast>[0]
let notices: Toast[]
let removed: number
/** What the last notice says now. */
let detail: string | undefined

await mock.module("../../src/toast", () => ({
  showToast(toast: Toast) {
    notices.push(toast)
    detail = toast.detail
    toast.onDetail?.((next) => (detail = next))
    return () => removed++
  },
}))
await mock.module("../../src/privy", () => ({ onSession: () => () => {} }))
await mock.module("../../src/v3/view", () => ({ txLink() {} }))
await mock.module("../../src/wallet-scope", () => ({ walletScope: () => null }))

const { clearPurchaseToast, leavePurchaseToast, tellPurchase } =
  await import("../../src/edition/purchase-toast")
const { purchaseFlow } = await import("../../src/gacha/purchase")
const { initialPurchase, purchaseView } = await import("../../src/gacha/purchase-view")

const settle = () => new Promise((resolve) => setImmediate(resolve))
let page: AbortController

beforeEach(() => {
  jest.useFakeTimers()
  notices = []
  removed = 0
  detail = undefined
  page = new AbortController()
})
afterEach(() => {
  page.abort()
  clearPurchaseToast()
  jest.useRealTimers()
})

/** A purchase whose balance cannot be read, told the way the panel tells it. `tick` ends the current wait. */
async function balanceUnknown() {
  let wait = Promise.withResolvers<void>()
  const services: PurchaseServices<string> = {
    readPool: async () => "open",
    readIntake: async () => "open",
    readCost: async () => 3_000_000,
    canPay: async () => null,
    embeddedSession: () => false,
    buy: () => Promise.reject(new Error("The wallet must not open")),
    readPurchase: () => Promise.reject(new Error("There is no purchase")),
  }
  const flow = purchaseFlow({
    services,
    price: 10_000_000,
    onChange: (state) => tellPurchase(state, purchaseView(state).notice, true),
    onDelivered() {},
    onShort() {},
    signal: page.signal,
    sleep: () => wait.promise,
  })
  const draw = flow.draw()
  await settle()
  jest.advanceTimersByTime(700)
  await draw
  expect(notices.map(({ title }) => title)).toEqual(["Can’t check now"])
  return {
    flow,
    tick: async () => {
      const done = wait
      wait = Promise.withResolvers()
      done.resolve()
      await settle()
    },
  }
}

test("a press that expires while it waits for the wallet is told after the balance notice was closed", async () => {
  const { flow, tick } = await balanceUnknown()
  notices[0]!.onVisibility?.("dismissed")
  await tick()
  expect(notices).toHaveLength(1)
  flow.noteExpiredPress()
  expect(notices.map(({ title }) => title)).toEqual(["Can’t check now", "Can’t check now"])
  await tick()
  expect(notices).toHaveLength(2)

  // The next press can expire in the same way.
  notices[1]!.onVisibility?.("dismissed")
  flow.noteExpiredPress()
  expect(notices).toHaveLength(3)
})

test("a press that expires replaces the balance notice still on screen", async () => {
  const { flow } = await balanceUnknown()
  flow.noteExpiredPress()
  expect(notices).toHaveLength(2)
  expect(removed).toBe(1)
})

test("the same answer to another press keeps the notice on screen, and closing it is final", async () => {
  const { flow, tick } = await balanceUnknown()
  const draw = flow.draw()
  await settle()
  jest.advanceTimersByTime(700)
  await draw
  expect(notices).toHaveLength(1)
  expect(removed).toBe(0)
  notices[0]!.onVisibility?.("dismissed")
  await tick()
  expect(notices).toHaveLength(1)
})

/** Tells how the last purchase ended while the next draw is open. */
function tellEnding(after: Aftermath) {
  const state: PurchaseState = {
    ...initialPurchase,
    pool: "open",
    intake: "open",
    cost: 3_000_000,
    after,
  }
  tellPurchase(state, purchaseView(state).notice, true)
  expect(notices).toHaveLength(1)
}

test("leaving Gacha takes away the notice of a wallet that did not sign", () => {
  tellEnding({ kind: "walletDidNotSign" })
  leavePurchaseToast()
  expect(removed).toBe(1)
})

test("leaving Gacha keeps the notice of a silent wallet without its retry", () => {
  tellEnding({ kind: "signatureTimeout", canRetry: true })
  const text = "Your wallet didn’t respond, so we stopped the purchase."
  expect(detail).toBe(`${text} You can draw again.`)
  leavePurchaseToast()
  expect(detail).toBe(text)
  expect(notices).toHaveLength(1)
  expect(removed).toBe(0)
})
