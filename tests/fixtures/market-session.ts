import { expect, mock, spyOn, test } from "bun:test"

import { drawIntentKey, type LinkedDraw } from "../../src/edition/draw-intent"
import { purchaseView, type PurchaseState } from "../../src/gacha/purchase-view"
import type { LoginAccount, Session } from "../../src/privy"
import { connectedWallet, noWallet } from "../../src/wallet-access"

const unselected = { ...noWallet, kind: "unselected" } as const
const buyer = (id: string): Session => ({
  ready: true,
  authenticated: true,
  wallet: unselected,
  user: { id, email: null },
})
const selected = (id: string, address = `wallet-${id}`) => {
  const wallet = connectedWallet(address, "Test wallet")
  return {
    ...buyer(id),
    wallet: { kind: "connected", account: wallet, signer: wallet },
  } satisfies Session
}
const signedOut: Session = { ready: false, authenticated: false, wallet: noWallet, user: null }
let session = signedOut
const listeners = new Set<(session: Session) => void>()
function publish(next: Session) {
  session = next
  for (const listener of listeners) listener(next)
}
type AfterLogin = (account: LoginAccount) => void
async function signInWithoutWallet(afterLogin: AfterLogin) {
  publish(buyer("A"))
  afterLogin({ user: "A", address: null })
  return true
}
let login: (afterLogin: AfterLogin) => Promise<boolean>
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
type Panel = Parameters<typeof import("../../src/edition/purchase-panel").purchasePanel>[0]
let draw: Panel["onDraw"]
let view: ReturnType<typeof purchaseView>
let shown: PurchaseState
let requests: (string | null | undefined)[]
let loads: (string | null | undefined)[]
let signatures: (string | undefined)[]
let notice: { buyer: string | null | undefined; retry: () => void } | undefined
let rests: number

await mock.module("../../src/privy", () => ({
  session: () => session,
  onSession(fn: (session: Session) => void) {
    listeners.add(fn)
    fn(session)
    return () => listeners.delete(fn)
  },
  signIn(afterLogin: AfterLogin) {
    return login(afterLogin)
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
await mock.module("../../src/edition/deposit", () => ({
  invalidateBalance() {},
  openDeposit() {},
  readBalance: async () => 100_000_000,
}))
await mock.module("../../src/edition/draw-audio", () => ({ prepareDrawAudio() {} }))
await mock.module("../../src/edition/pack-opening/audio-context", () => ({
  packSpeaker: () => ({ activate() {}, rest: () => rests++ }),
}))
await mock.module("../../src/edition/pack-opening/opening", () => ({ playOpening() {} }))
await mock.module("../../src/edition/purchase-source", () => ({
  async purchaseSource() {
    loads.push(session.user?.id)
    return {
      start: {},
      services: {
        readPool: async () => "open",
        readIntake: async () => "open",
        readCost: async () => 3_000_000,
        canPay: async () => true,
        async buy({ walletOpens }: { walletOpens: () => void }) {
          walletOpens()
          signatures.push(session.wallet.signer?.address)
          return "cancelled" as const
        },
      },
    }
  },
}))

const { default: market } = await import("../../src/edition/market")

function storage(entries?: [string, string][]) {
  const values = new Map(entries)
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  }
}

function boot(first: Session, handoff?: { intent: LinkedDraw; claim: Promise<void> }) {
  publish(first)
  login = signInWithoutWallet
  loads = []
  requests = []
  signatures = []
  rests = 0
  notice = undefined
  const page = new AbortController()
  const node = { isConnected: true, dataset: {} }
  Object.assign(globalThis, {
    document: Object.assign(new EventTarget(), {
      documentElement: { dataset: {} },
      getElementById: () => node,
      referrer: handoff?.intent.source ?? "",
    }),
    window: new EventTarget(),
    location: new URL("https://example.test/?lang=en"),
    sessionStorage: storage(handoff ? [[drawIntentKey, JSON.stringify(handoff.intent)]] : []),
    localStorage: storage(),
    matchMedia: () => new EventTarget(),
    Element: class {},
    IntersectionObserver: class {
      observe() {}
      disconnect() {}
    },
  })
  if (handoff) {
    const lock = Object.getOwnPropertyDescriptor(navigator, "locks")
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        async request(_key: string, claim: () => boolean) {
          await handoff.claim
          return claim()
        },
      },
    })
    const entries = spyOn(performance, "getEntriesByType").mockReturnValue([
      { type: "navigate" } as unknown as PerformanceNavigationTiming,
    ])
    page.signal.addEventListener("abort", () => {
      entries.mockRestore()
      if (lock) Object.defineProperty(navigator, "locks", lock)
      else Reflect.deleteProperty(navigator, "locks")
    })
  }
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

test("a guest draw continues with the wallet of the sign-in when another wallet appears first", async () => {
  const page = boot({ ...signedOut, ready: true })
  login = async (afterLogin) => {
    publish(selected("A", "embedded"))
    await settle()
    publish(selected("A", "external"))
    afterLogin({ user: "A", address: "external" })
    return true
  }
  try {
    await settle()
    draw(new Event("click") as MouseEvent)
    await settle()
    await settle()
    expect(loads).toEqual([undefined, "A", "A"])
    expect(signatures).toEqual(["external"])
  } finally {
    page.abort()
  }
})

for (const [name, beforeClaim, expected] of [
  ["the same buyer and wallet continue once after startup", [selected("A")], ["wallet-A"]],
  ["a different buyer cannot use the linked press", [selected("B", "wallet-A")], []],
  ["confirmed sign-out clears the linked press", [{ ...signedOut, ready: true }], []],
  [
    "confirmed sign-out clears the linked press even after the same buyer returns before the claim",
    [{ ...signedOut, ready: true }, selected("A")],
    [],
  ],
] as const) {
  test(`a signed-in buyer arrives from Market in a new document: ${name}`, async () => {
    const claim = Promise.withResolvers<void>()
    const page = boot(signedOut, {
      claim: claim.promise,
      intent: {
        id: "market-press",
        at: Date.now(),
        source: "https://example.test/market?lang=en",
        target: "https://example.test/?lang=en",
        route: "document",
        account: { user: "A", address: "wallet-A" },
      },
    })
    try {
      await settle()
      expect(loads).toEqual([])
      expect(signatures).toEqual([])
      for (const next of beforeClaim) {
        publish(next)
        await settle()
      }
      claim.resolve()
      await settle()
      publish(selected("A"))
      await settle()
      expect(signatures).toEqual([...expected])
    } finally {
      page.abort()
    }
  })
}
