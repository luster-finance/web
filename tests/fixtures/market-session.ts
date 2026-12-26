import { expect, mock, spyOn, test } from "bun:test"

import { drawDeadline, drawIntentKey, type LinkedDraw } from "../../src/edition/draw-intent"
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
type LoginFailure = (retryable: boolean) => void
async function signInWithoutWallet(afterLogin: AfterLogin) {
  publish(buyer("A"))
  afterLogin({ user: "A", address: null })
  return true
}
let login: (afterLogin: AfterLogin, onFailure: LoginFailure) => Promise<boolean>
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
type Panel = Parameters<typeof import("../../src/edition/purchase-panel").purchasePanel>[0]
let draw: Panel["onDraw"]
let view: ReturnType<typeof purchaseView>
let shown: PurchaseState
let requests: (string | null | undefined)[]
let loads: (string | null | undefined)[]
let signatures: (string | undefined)[]
/** How often the page itself told the buyer that a press started nothing. */
let answers: number
let notice: { buyer: string | null | undefined; retry: () => void } | undefined
let rests: number
let restsBeforeSigning: number | undefined
let sourceFails: boolean
let outcome: "cancelled" | "reload"
/** Whether each purchase went without the wallet's own confirmation. */
let unconfirmed: boolean[]
let openedCoins: number[]
let beforeSignature: (() => void) | undefined

await mock.module("../../src/privy", () => ({
  session: () => session,
  onSession(fn: (session: Session) => void) {
    listeners.add(fn)
    fn(session)
    return () => listeners.delete(fn)
  },
  signIn(afterLogin: AfterLogin, onFailure: LoginFailure) {
    return login(afterLogin, onFailure)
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
    return (state: PurchaseState, options?: { asked?: boolean }) => {
      if (options?.asked || (state.after?.kind === "expiredPress" && !shown.after)) answers++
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
await mock.module("../../src/edition/coin-sheet", () => ({
  openCoin: (serial: number) => void openedCoins.push(serial),
}))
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
    if (sourceFails) throw new Error("Fixture source failed")
    return {
      start: {},
      services: {
        readPool: async () => "open",
        readIntake: async () => "open",
        readCost: async () => 3_000_000,
        canPay: async () => true,
        async buy(request: {
          walletOpens: () => void
          hideWalletUI: boolean
          canStart: () => Promise<boolean>
        }) {
          beforeSignature?.()
          if (!(await request.canStart())) return "abandoned"
          request.walletOpens()
          unconfirmed.push(request.hideWalletUI)
          signatures.push(session.wallet.signer?.address)
          restsBeforeSigning ??= rests
          return outcome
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

function boot(
  first: Session,
  handoff?: { intent: LinkedDraw; claim: Promise<void> },
  address = "/?lang=en",
) {
  publish(first)
  login = signInWithoutWallet
  loads = []
  requests = []
  signatures = []
  rests = 0
  restsBeforeSigning = undefined
  answers = 0
  sourceFails = false
  outcome = "cancelled"
  unconfirmed = []
  openedCoins = []
  beforeSignature = undefined
  notice = undefined
  const page = new AbortController()
  const node = { isConnected: true, dataset: {} }
  Object.assign(globalThis, {
    history: {
      state: null as unknown,
      pushState(state: unknown) {
        this.state = state
      },
      replaceState(state: unknown) {
        this.state = state
      },
      back() {
        this.state = null
        window.dispatchEvent(new Event("popstate"))
      },
    },
    scrollY: 0,
    document: Object.assign(new EventTarget(), {
      documentElement: { dataset: {} },
      getElementById: () => node,
      referrer: handoff?.intent.source ?? "",
    }),
    window: new EventTarget(),
    location: new URL(address, "https://example.test"),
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
    // The sound the press started is still there for the pack.
    expect(restsBeforeSigning).toBe(0)
  } finally {
    page.abort()
  }
})

/** Goes to another page of the site and comes back. */
function visitProfile() {
  for (const path of ["/profile", "/"]) {
    location.pathname = path
    window.dispatchEvent(new Event("popstate"))
  }
}
type Waiting = { answer: (address: string) => void; fail: LoginFailure; clock: { now: number } }
for (const [name, end, told] of [
  [
    "the purchase cannot be loaded",
    async () => {
      sourceFails = true
      publish(selected("A", "embedded"))
      await settle()
      sourceFails = false
    },
    true,
  ],
  ["the buyer visits another page", visitProfile],
  ["the page is left and restored", () => window.dispatchEvent(new Event("pagehide"))],
  ["another buyer signs in", () => publish(selected("B"))],
  [
    "the sign-in names another wallet",
    ({ answer }) => {
      answer("other")
      return settle()
    },
  ],
  [
    "the wallet goes away after the sign-in named it",
    ({ answer }) => {
      publish(selected("A", "external"))
      answer("external")
      publish({ ...buyer("A"), wallet: { ...noWallet, kind: "connecting" } })
    },
  ],
  ["five minutes pass", ({ clock }) => (clock.now += 5 * 60_000), true],
  ["the sign-in is cancelled", ({ fail }) => fail(false)],
] as [string, (waiting: Waiting) => unknown, boolean?][])
  test(`a guest draw waiting for its sign-in starts nothing once ${name}`, async () => {
    const clock = { now: Date.now() }
    const now = spyOn(Date, "now").mockImplementation(() => clock.now)
    const page = boot({ ...signedOut, ready: true })
    let answer: Waiting["answer"]
    let fail: LoginFailure
    login = (afterLogin, onFailure) => {
      answer = (address) => afterLogin({ user: "A", address })
      fail = onFailure
      return new Promise(() => {})
    }
    try {
      await settle()
      draw(new Event("click") as MouseEvent)
      await settle()
      if (name !== "the purchase cannot be loaded") publish(selected("A", "embedded"))
      await end({ answer: answer!, fail: fail!, clock })
      // The answer the press was waiting for comes all the same.
      publish(selected("A", "external"))
      answer!("external")
      await settle()
      await settle()
      expect(signatures).toEqual([])
      expect(answers).toBe(told ? 1 : 0)
      draw(new Event("click") as MouseEvent)
      await settle()
      expect(signatures).toEqual(["external"])
    } finally {
      page.abort()
      now.mockRestore()
    }
  })

for (const [state, account] of [
  ["one is connected", selected("A")],
  ["none is chosen", buyer("A")],
] as const)
  test(`a guest draw ends when the sign-in names no wallet while ${state}`, async () => {
    const page = boot({ ...signedOut, ready: true })
    login = async (afterLogin) => {
      publish(account)
      // The answer reaches a purchase that could start at once.
      await settle()
      afterLogin({ user: "A", address: undefined })
      return true
    }
    try {
      await settle()
      draw(new Event("click") as MouseEvent)
      await settle()
      await settle()
      expect(requests).toEqual([])
      expect(signatures).toEqual([])
      publish(selected("A"))
      await settle()
      expect(signatures).toEqual([])
      draw(new Event("click") as MouseEvent)
      await settle()
      expect(signatures).toEqual(["wallet-A"])
    } finally {
      page.abort()
    }
  })

test("a guest draw survives a sign-in that failed and is tried again, for one signature", async () => {
  const page = boot({ ...signedOut, ready: true })
  let retry: () => void
  login = async (afterLogin, onFailure) => {
    onFailure(true)
    retry = () => {
      publish(selected("A"))
      afterLogin({ user: "A", address: "wallet-A" })
    }
    return false
  }
  try {
    await settle()
    draw(new Event("click") as MouseEvent)
    await settle()
    expect(signatures).toEqual([])
    retry!()
    await settle()
    await settle()
    expect(signatures).toEqual(["wallet-A"])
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

const pressed = (id: string, change: Partial<LinkedDraw> = {}): LinkedDraw => ({
  id,
  at: Date.now(),
  source: "https://example.test/profile",
  target: "https://example.test/?lang=en",
  route: "client",
  account: { user: "A", address: "wallet-A" },
  ...change,
})
/** Draw now on the opening screen of Profile, while this page is still under it. */
function pressOver(intent: LinkedDraw) {
  Object.assign(document, { linkedDraw: intent })
  sessionStorage.setItem(drawIntentKey, JSON.stringify(intent))
  document.dispatchEvent(new Event("luster-linked-draw"))
}
/** Holds every claim until the test lets them go, in the order of the presses. */
function holdClaims() {
  const lock = Object.getOwnPropertyDescriptor(navigator, "locks")
  const held = Promise.withResolvers<void>()
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      async request(_key: string, claim: () => boolean) {
        await held.promise
        return claim()
      },
    },
  })
  return {
    release: held.resolve,
    restore() {
      if (lock) Object.defineProperty(navigator, "locks", lock)
      else Reflect.deleteProperty(navigator, "locks")
    },
  }
}

for (const [used, expected] of [
  ["first", ["wallet-A"]],
  ["second", []],
] as const)
  test(`of two presses waiting for their claims only the second draws (${used} one already used)`, async () => {
    const claims = holdClaims()
    const page = boot(selected("A"))
    try {
      await settle()
      const presses = { first: pressed("first"), second: pressed("second") }
      localStorage.setItem(
        "luster-used-draw-intents",
        JSON.stringify([[used, drawDeadline(presses[used])]]),
      )
      pressOver(presses.first)
      pressOver(presses.second)
      claims.release()
      await settle()
      await settle()
      expect(signatures).toEqual([...expected])
    } finally {
      page.abort()
      claims.restore()
    }
  })

for (const [name, change] of [
  ["whose buyer was unknown", { account: null, noticeOnly: true }],
  ["that is 30 seconds old", { at: Date.now() - 30_000 }],
] as const)
  test(`a press over Gacha ${name} only tells the buyer`, async () => {
    const page = boot(selected("A"))
    let logins = 0
    login = async () => ++logins > 0
    try {
      await settle()
      pressOver(pressed("press", change))
      await settle()
      expect({ answers, signatures, logins }).toEqual({ answers: 1, signatures: [], logins: 0 })
    } finally {
      page.abort()
    }
  })

test("a press over Gacha is told to reload when only a reload can start a purchase", async () => {
  const claims = holdClaims()
  claims.release()
  const page = boot(selected("A"))
  try {
    await settle()
    outcome = "reload"
    draw(new Event("click") as MouseEvent)
    await settle()
    expect(shown.quoteIssue).toBe("reload")
    expect(answers).toBe(0)
    pressOver(pressed("press"))
    await settle()
    expect(answers).toBe(1)
    expect(signatures).toEqual(["wallet-A"])
  } finally {
    page.abort()
    claims.restore()
  }
})

test("a press over Gacha loads a purchase that could not be loaded, and draws once", async () => {
  const claims = holdClaims()
  claims.release()
  const failure = spyOn(console, "error").mockImplementation(() => {})
  const page = boot(signedOut)
  try {
    sourceFails = true
    publish(selected("A"))
    await settle()
    expect(shown.pool).toBe("unreadable")
    sourceFails = false
    pressOver(pressed("press"))
    await settle()
    await settle()
    expect(loads).toEqual(["A", "A"])
    expect(signatures).toEqual(["wallet-A"])
  } finally {
    page.abort()
    claims.restore()
    failure.mockRestore()
  }
})

const accountOf = (id: string) => ({ user: id, address: `wallet-${id}` })
for (const [name, change, expected] of [
  ["1", { account: accountOf("B"), tabAccount: accountOf("B") }, ["wallet-B"]],
  ["2", { account: accountOf("B"), tabAccount: accountOf("A") }, []],
  ["3", { account: accountOf("B"), tabAccount: null }, []],
  ["4", { account: null, noticeOnly: true, tabAccount: accountOf("A") }, []],
] as const)
  test(`a linked press and the sign-in session (${name})`, async () => {
    const claims = holdClaims()
    claims.release()
    const page = boot(signedOut)
    try {
      pressOver(pressed("press", change))
      await settle()
      publish(selected("B"))
      await settle()
      await settle()
      expect({ signatures, answers }).toEqual({ signatures: [...expected], answers: 0 })
      expect(view.step).toBe("ready")
      if (!expected.length) expect(rests).toBeGreaterThan(0)
      draw(new Event("click") as MouseEvent)
      await settle()
      expect(signatures).toEqual([...expected, "wallet-B"])
    } finally {
      page.abort()
      claims.restore()
    }
  })

test("a draw and the sign-in session", async () => {
  const claims = holdClaims()
  claims.release()
  const page = boot(selected("A"))
  try {
    await settle()
    beforeSignature = () => (session = selected("B", "wallet-A"))
    pressOver(pressed("press", { tabAccount: accountOf("A") }))
    await settle()
    expect(signatures).toEqual([])
    expect(view.step).toBe("ready")
  } finally {
    page.abort()
    claims.restore()
  }
})

for (const [name, amounts, hidden] of [
  ["beside its amounts skips", { price: 10 ** 12, cost: 10 ** 12 }, true],
  ["before its fee keeps", { price: 10 ** 12, cost: null }, false],
  ["without amounts keeps", undefined, false],
] as const)
  test(`a press over Gacha ${name} the wallet's confirmation`, async () => {
    const claims = holdClaims()
    claims.release()
    const page = boot(selected("A"))
    try {
      await settle()
      pressOver(pressed("press", { shown: amounts }))
      await settle()
      expect(unconfirmed).toEqual([hidden])
    } finally {
      page.abort()
      claims.restore()
    }
  })

for (const [name, change, opened] of [
  ["a press that can draw", {}, []],
  ["a press that only tells the buyer", { account: null, noticeOnly: true }, [12]],
  ["a press that is 30 seconds old", { at: Date.now() - 30_000 }, [12]],
  ["no press", undefined, [12]],
] as const)
  test(`Gacha at the address of a coin starts with ${opened.length ? "its" : "no"} sheet after ${name}`, () => {
    const address = "https://example.test/?coin=12"
    const intent = change && pressed("press", { target: address, route: "document", ...change })
    const page = boot(selected("A"), intent && { intent, claim: Promise.resolve() }, "/?coin=12")
    try {
      expect(openedCoins).toEqual([...opened])
    } finally {
      page.abort()
    }
  })
