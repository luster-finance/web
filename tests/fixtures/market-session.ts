import { expect, mock, test } from "bun:test"

import { purchaseView, type PurchaseState } from "../../src/gacha/purchase-view"
import type { Session } from "../../src/privy"
import { noWallet } from "../../src/wallet-access"

const unselected = { ...noWallet, kind: "unselected" } as const
const buyer = (id: string): Session => ({
  ready: true,
  authenticated: true,
  wallet: unselected,
  user: { id, email: null, method: "wallet" },
})
const signedOut: Session = { ready: false, authenticated: false, wallet: noWallet, user: null }
let session = signedOut
const listeners = new Set<(session: Session) => void>()
function publish(next: Session) {
  session = next
  for (const listener of listeners) listener(next)
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
type Panel = Parameters<typeof import("../../src/edition/purchase-panel").purchasePanel>[0]
let draw: Panel["onDraw"]
let view: ReturnType<typeof purchaseView>
let shown: PurchaseState
let requests: (string | null | undefined)[]
let loads: (string | null | undefined)[]
let notice: { buyer: string | null | undefined; retry: () => void } | undefined
let rests: number

await mock.module("../../src/privy", () => ({
  session: () => session,
  onSession(fn: (session: Session) => void) {
    listeners.add(fn)
    fn(session)
    return () => listeners.delete(fn)
  },
  async signIn(afterLogin: () => void) {
    publish(buyer("A"))
    afterLogin()
    return true
  },
  async reconnectWallet(signal: AbortSignal) {
    if (signal.aborted) return "cancelled"
    requests.push(session.user?.id)
    return "unavailable"
  },
}))
await mock.module("../../src/edition/purchase-panel", () => ({
  purchasePanel({ onDraw }: Panel) {
    draw = onDraw
    return (state: PurchaseState) => {
      shown = state
      view = purchaseView(state)
    }
  },
}))
await mock.module("../../src/operation-notice", () => ({
  showWalletConnectionFailure(_result: string, { retry }: { retry: () => void }) {
    const entry = { buyer: session.user?.id, retry }
    notice = entry
    return () => {
      if (notice === entry) notice = undefined
    }
  },
}))
const { IndexError } = await import("../../src/v3/api")
await mock.module("../../src/v3/api", () => ({
  IndexError,
  events: async () => ({ events: [], pages: 1 }),
  inventory: () => new Promise(() => {}),
  indexPoll: () => () => {},
  latestPool: () => null,
  latestPulls: () => null,
}))
await mock.module("../../src/edition/coin-grid", () => ({ bindCoinGrid: () => () => {} }))
await mock.module("../../src/edition/coin-sheet", () => ({ openCoin() {} }))
await mock.module("../../src/edition/machine", () => ({ pullItem() {}, openResultSheet() {} }))
await mock.module("../../src/edition/purchase-result", () => ({ purchaseResultCard() {} }))
await mock.module("../../src/edition/sheet", () => ({ topSheet: () => null, openSheet() {} }))
await mock.module("../../src/edition/ticker", () => ({ ticker: () => ({ show() {}, note() {} }) }))
await mock.module("../../src/edition/draw-audio", () => ({ prepareDrawAudio() {} }))
await mock.module("../../src/edition/pack-opening/audio-context", () => ({
  packSpeaker: () => ({ activate() {}, rest: () => rests++ }),
}))
await mock.module("../../src/edition/purchase-source", () => ({
  async purchaseSource() {
    loads.push(session.user?.id)
    return {
      start: {},
      services: {
        readPool: async () => "open",
        readIntake: async () => "open",
        readCost: async () => 3_000_000,
      },
    }
  },
}))

const { default: market } = await import("../../src/edition/market")

function boot(first: Session) {
  session = first
  loads = []
  requests = []
  rests = 0
  notice = undefined
  const page = new AbortController()
  const node = { isConnected: true, dataset: {} }
  Object.assign(globalThis, {
    document: Object.assign(new EventTarget(), { getElementById: () => node }),
    window: new EventTarget(),
    location: new URL("https://example.test/?lang=en"),
    sessionStorage: { getItem: () => null, removeItem() {} },
    matchMedia: () => new EventTarget(),
    IntersectionObserver: class {
      observe() {}
      disconnect() {}
    },
  })
  market(page.signal)
  return page
}

for (const gap of [true, false]) {
  test(`a different unselected buyer gets a fresh flow ${gap ? "after" : "without"} a readiness gap`, async () => {
    const page = boot(buyer("A"))
    try {
      await settle()
      draw(new Event("click") as MouseEvent)
      await settle()
      expect(requests).toEqual(["A"])
      expect(notice?.buyer).toBe("A")
      const oldRetry = notice!.retry
      const previousRests = rests
      expect(shown.cost).toBe(3_000_000)
      if (gap) {
        publish(signedOut)
        expect(notice).toBeUndefined()
        expect(rests).toBeGreaterThan(previousRests)
      }
      publish(buyer("B"))
      expect(shown.cost).toBeUndefined()
      publish(buyer("B"))
      await settle()
      expect(notice).toBeUndefined()
      expect(loads).toEqual(["A", "B"])
      expect(rests).toBeGreaterThan(previousRests)
      expect(view.step).toBe("ready")
      oldRetry()
      await settle()
      expect(requests).toEqual(["A"])
      draw(new Event("click") as MouseEvent)
      await settle()
      expect(requests).toEqual(["A", "B"])
      expect(notice?.buyer).toBe("B")
    } finally {
      page.abort()
    }
  })
}

test("a guest draw continues after signing in and can retry for the same unselected buyer", async () => {
  const page = boot({ ...signedOut, ready: true })
  try {
    await settle()
    draw(new Event("click") as MouseEvent)
    await settle()
    expect(requests).toEqual(["A"])
    expect(notice?.buyer).toBe("A")
    notice!.retry()
    await settle()
    expect(requests).toEqual(["A", "A"])
    expect(loads).toEqual([undefined])
  } finally {
    page.abort()
  }
})
