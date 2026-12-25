import { afterEach, beforeEach, expect, jest, mock, test } from "bun:test"

import { displayedSol } from "../../src/gacha/draw-wallet-ui"
import { purchaseFlow } from "../../src/gacha/purchase"
import { aboutSol, initialPurchase, purchaseView, sol } from "../../src/gacha/purchase-view"

const price = 120_000
const action = { dataset: {} as Record<string, string> }
Object.assign(globalThis, {
  location: new URL("https://preview.example/?purchase=ready"),
  document: Object.assign(new EventTarget(), {
    documentElement: { dataset: {} },
    getElementById: () => action,
  }),
})
let approvals: string[]
// The preview build puts its own session in the place of Privy (vite.config.ts).
await mock.module("../../src/privy", () => import("../../scripts/pr-preview/session"))
const ui = await import("../../src/ui")
await mock.module("../../src/ui", () => ({ ...ui, h() {} }))
const sheet = await import("../../src/edition/sheet")
await mock.module("../../src/edition/sheet", () => ({
  ...sheet,
  openSheet(name: string, _content: unknown, { onClose }: { onClose: () => void }) {
    approvals.push(name)
    // Every approval is turned down, so only a purchase without one delivers a coin.
    queueMicrotask(onClose)
    return { close() {}, dispose() {} }
  },
}))
const balance = await import("../../src/edition/draw-balance")
await mock.module("../../src/edition/draw-balance", () => ({
  ...balance,
  networkCost: async () => ({ cost: 3_000_000, reserve: 1_000_000 }),
}))
await mock.module("../../src/edition/deposit", () => ({ readBalance: async () => 420_000_000 }))

const { purchaseSource } = await import("../../scripts/pr-preview/purchase-source")

let page: AbortController
beforeEach(() => {
  jest.useFakeTimers()
  approvals = []
  action.dataset = {}
  page = new AbortController()
})
afterEach(() => {
  page.abort()
  jest.useRealTimers()
})

async function time(ms: number) {
  for (let passed = 0; passed < ms; passed += 100) {
    jest.advanceTimersByTime(100)
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}

/** Opens the preview's page on a sample purchase. */
async function open(query: string) {
  Object.assign(globalThis, { location: new URL("https://preview.example/?" + query) })
  const { signal } = page
  const source = await purchaseSource({
    wallet: "buyer",
    price,
    active: () => true,
    indexedPool: () => "open",
    signal,
  })
  const shown = { state: { ...initialPurchase, ...source.start }, delivered: 0 }
  const flow = purchaseFlow({
    services: source.services,
    price,
    start: source.start,
    signal,
    onShort() {},
    onChange(next) {
      shown.state = next
      action.dataset.purchaseStep = purchaseView(next).step
    },
    onDelivered(_result, seen) {
      shown.delivered++
      seen()
    },
  })
  await time(1_000)
  return { flow, shown }
}

/** Buys twice, each time by the price and fee the page shows. */
async function buyTwice(query: string) {
  const { flow, shown } = await open("purchase=ready&wait=2&" + query)
  const confirmed: boolean[] = []
  for (let press = 0; press < 2; press++) {
    const before = approvals.length
    const { cost } = shown.state
    void flow.draw(undefined, {
      price: displayedSol(sol(price)),
      cost: cost == null ? null : displayedSol(aboutSol(cost)),
    })
    await time(12_000)
    confirmed.push(approvals.length > before)
  }
  return { confirmed, delivered: shown.delivered, signatures: action.dataset.signatures }
}

for (const [query, confirmed, delivered] of [
  ["login=email", [false, false], 2],
  // The refused first purchase leaves its fee on screen for the next press.
  ["login=email&fee=late", [true, false], 1],
  ["login=email&fee=raised", [true, true], 0],
  ["login=email&wallet=external", [true, true], 0],
  ["", [true, true], 0],
] as const)
  test(`the sample wallet asks for approval as the real one would (${query || "no sign-in named"})`, async () => {
    expect(await buyTwice(query)).toEqual({
      confirmed: [...confirmed],
      delivered,
      signatures: "2",
    })
  })

for (const [query, early, late] of [
  // Time to read the first sentence before the page knows that the buyer can draw again.
  [
    "login=email",
    "The purchase didn’t go through.",
    "The purchase didn’t go through. You can draw again.",
  ],
  [
    "",
    "Your wallet didn’t respond, so we stopped the purchase. You can draw again.",
    "Your wallet didn’t respond, so we stopped the purchase. You can draw again.",
  ],
] as const)
  test(`the sample signature timeout speaks to its buyer (${query || "no sign-in named"})`, async () => {
    const { shown } = await open("purchase=signature-timeout&" + query)
    const detail = () => purchaseView(shown.state).notice?.detail
    await time(2_000)
    expect(detail()).toBe(early)
    await time(4_000)
    expect(detail()).toBe(late)
  })
