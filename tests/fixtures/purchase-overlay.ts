import { afterEach, beforeEach, expect, jest, mock, test } from "bun:test"

import type { DrawAccount, LinkedDraw } from "../../src/edition/draw-intent"
import type { PackExit, PackResult } from "../../src/edition/pack-reveal"
import type { purchaseResultCard } from "../../src/edition/purchase-result"
import type { Sheet } from "../../src/edition/sheet"
import type { ShownDrawAmounts } from "../../src/gacha/draw-wallet-ui"
import type { BuyOutcome, PurchaseRead, PurchaseServices } from "../../src/gacha/purchase"
import type { SavedPurchase } from "../../src/gacha/purchase-record"
import type { OwnPurchase, Pool } from "../../src/gacha/purchase-view"
import { pressMenu } from "../../src/menu-press"
import type { LoginAccount, Session } from "../../src/privy"
import {
  connectedWallet,
  noWallet,
  type WalletAccess,
  type WalletConnection,
} from "../../src/wallet-access"

class Element extends EventTarget {
  readonly dataset: Record<string, string> = {}
  readonly classList = { remove() {}, toggle() {} }
  readonly style = { setProperty() {} }
  readonly elements = new Map<string, Element>()
  readonly attributes = new Map<string, string>()
  readonly parentElement = { style: this.style }
  textContent = ""
  isConnected = true
  onclick?: (event: MouseEvent) => void
  querySelector(selector: string) {
    return this.elements.get(selector) ?? null
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value)
  }
  removeAttribute(name: string) {
    this.attributes.delete(name)
  }
  toggleAttribute(name: string, on: boolean) {
    if (on) this.attributes.set(name, "")
    else this.attributes.delete(name)
  }
  append(...nodes: unknown[]) {
    this.textContent += nodes.join("")
  }
  replaceChildren(...nodes: unknown[]) {
    this.textContent = nodes.join("")
  }
  focus() {
    doc.activeElement = this
  }
  getClientRects() {
    return [true]
  }
  click() {
    this.onclick?.({ currentTarget: this, isTrusted: false } as unknown as MouseEvent)
  }
}

class Document extends EventTarget {
  readonly elements = new Map<string, Element>()
  readonly body = new Element()
  readonly documentElement = { lang: "en", dataset: {} }
  readonly drawActivation = () => "draw" as const
  activeElement = this.body
  hidden = false
  linkedDraw?: LinkedDraw
  getElementById(id: string) {
    return this.elements.get(id) ?? null
  }
  querySelector() {
    return null
  }
  querySelectorAll() {
    return []
  }
  createElement() {
    return new Element()
  }
  createTextNode(text: string) {
    return { toString: () => text }
  }
}

let doc: Document
let win: EventTarget
let page: AbortController
let location: URL
const scope = { address: "buyer", user: "user" }
const signer = connectedWallet(scope.address, "Fixture wallet")
const connected = { kind: "connected", account: signer, signer } as const
const ticket = "ticket"
const signature = "signature"
const purchase: SavedPurchase = {
  ticket,
  signature,
  serial: 1,
  buyer: scope.address,
  blockValue: "block",
  slot: 1,
  at: 1,
  poolBefore: 2,
}
type Toast = Parameters<typeof import("../../src/toast").showToast>[0]
let notices: Toast[]
let toast: (Toast & { dismiss(): void }) | undefined
const receipt = { async close() {} }
let read: () => PurchaseRead<SavedPurchase>
let pool: Pool
let poolAnswer: Promise<Exclude<Pool, "unreadable">> | undefined
let sourceFailures: number
let restoredPurchase: OwnPurchase | undefined
let loads: number
let reads: number
let signatures: number
let seen: number
let outage: boolean
let accepted: PromiseWithResolvers<boolean>
let sending: Promise<BuyOutcome>
let signatureFailure: "signatureTimeout" | "signatureExpired" | "cancelled" | undefined
/** Holds the answer of the wallet that is asked to sign. */
let answering: Promise<void> | undefined
let unprepared = false
let feeUnreadable = false
let outdated = false
let quotes = 0
/** The price and fee on screen at the press. */
let amounts: ShownDrawAmounts | undefined
/** Whether each signature was asked for without the wallet's own confirmation. */
let hidden: boolean[]
let drawAgain: Element
/** Ends the reads of the fee beside Draw again. Without it the result has no fee. */
let resultFee: AbortSignal | undefined
let balance: Promise<number> | undefined
let funded: boolean | Promise<boolean>
let deposits: number
let sourceReady: Promise<void> | undefined
let authenticated: boolean
let buyerId: string
let signingIn: PromiseWithResolvers<void>
let claiming: Promise<void> | undefined
let wallet: WalletAccess
let reconnecting: PromiseWithResolvers<WalletConnection>
let connections: number
let balanceReads: number
let rests: number
let sessionListeners: Set<(state: Session) => void>
let mockOpening: ReturnType<typeof opening> | undefined
let opens: number
let resultSheet: Sheet | undefined
let holdResult: boolean
const delivered = () => ({
  delivered: purchase,
  ...receipt,
  async seen() {
    seen++
    return true
  },
})
const settle = async () => {
  for (let turn = 0; turn < 3; turn++) await new Promise<void>((resolve) => setImmediate(resolve))
}
async function time(ms = 2_500) {
  jest.advanceTimersByTime(ms)
  await settle()
}
function visibility(hidden: boolean) {
  doc.hidden = hidden
  doc.dispatchEvent(new Event("visibilitychange"))
}
function traverse(destination: string) {
  location.href = new URL(destination, location.href).href
  win.dispatchEvent(new Event("popstate"))
}
/** A press on Draw now in Profile, which the router brought here. */
function linkDraw(account: DrawAccount | null, pointer?: boolean, shown?: ShownDrawAmounts) {
  const intent: LinkedDraw = {
    id: "linked-press",
    at: Date.now(),
    account,
    source: "https://example.test/profile",
    target: location.href,
    route: "client",
    pointer,
    shown,
  }
  doc.linkedDraw = intent
  sessionStorage.getItem = () => JSON.stringify(intent)
}
const button = () => doc.getElementById("m-action")!.querySelector("button")!
const spoken = () => doc.getElementById("m-action")!.querySelector("[role=status]")!.textContent
const lifted = () => Object.hasOwn(doc.getElementById("m-stage")!.dataset, "purchaseLift")
async function draw() {
  button().click()
  await settle()
}
const headlines = () => notices.map(({ title }) => title)
const session = (): Session => ({
  ready: true,
  authenticated,
  user: authenticated ? { id: buyerId, email: null } : null,
  wallet: authenticated ? wallet : noWallet,
})
function publishSession() {
  for (const listener of sessionListeners) listener(session())
}
const failed = "You weren’t charged for the draw"
const unknown = "We can’t confirm the result yet"
const returning = "Returning 0.00012 SOL"
const refunded = "0.00012 SOL returned"
const ready = "Your coin is here"

function opening(
  _id: string,
  result: Promise<PackResult | null>,
  show: (card: ReturnType<PackResult["renderCard"]>) => Sheet | undefined,
  signal: AbortSignal,
  _current: () => boolean,
  _speaker: unknown,
  { onExit }: { onExit: (reason: PackExit) => void },
) {
  opens++
  const finished = Promise.withResolvers<void>()
  let closing: PackExit | undefined
  function end() {
    if (closing) onExit(closing)
    finished.resolve()
  }
  signal.addEventListener("abort", () => finished.resolve(), { once: true })
  void result.then((value) => {
    if (signal.aborted || closing) return
    if (value) {
      show(value.renderCard())
      if (!holdResult) end()
    } else {
      closing = "failed"
      end()
    }
  })
  const instance = {
    done: finished.promise,
    get visible() {
      return !signal.aborted
    },
    unread(_unread: boolean) {},
    startClose(reason: PackExit) {
      closing = reason
    },
    end,
  }
  mockOpening = instance
  return instance
}

await mock.module("../../src/analytics/browser", () => ({ emit() {}, receipt() {} }))
await mock.module("../../src/privy", () => ({
  session,
  sessionRestorationUnresolved: () => false,
  async signIn(afterLogin: (account: LoginAccount) => void) {
    await signingIn.promise
    afterLogin({ user: buyerId, address: wallet.account?.address ?? null })
    return true
  },

  async reconnectWallet() {
    connections++
    wallet = { kind: "connecting", account: null, signer: null }
    publishSession()
    const result = await reconnecting.promise
    wallet = result === "connected" ? connected : { ...noWallet, kind: "unselected" }
    publishSession()
    return result
  },
  onSession(fn: (state: Session) => void) {
    sessionListeners.add(fn)
    fn(session())
    return () => sessionListeners.delete(fn)
  },
}))
await mock.module("../../src/wallet-scope", () => ({
  walletScope: () => (session().wallet.account ? scope : null),
}))
await mock.module("../../src/edition/coin-grid", () => ({ bindCoinGrid: () => () => {} }))
await mock.module("../../src/edition/coin-sheet", () => ({ openCoin() {} }))
await mock.module("../../src/edition/deposit", () => ({
  invalidateBalance() {},
  openDeposit: () => deposits++,
  async readBalance() {
    balanceReads++
    return balance ?? 100_000_000
  },
}))
await mock.module("../../src/edition/draw-amounts", () => ({
  // Closing the result takes its button off the screen, with the amounts beside it.
  shownDrawAmounts: (pressed: unknown) =>
    pressed && (pressed !== drawAgain || resultSheet?.isOpen) ? amounts : undefined,
}))
await mock.module("../../src/edition/draw-audio", () => ({ prepareDrawAudio() {} }))
await mock.module("../../src/edition/free-draw-intent", () => ({ takeLinkedDrawAudio() {} }))
await mock.module("../../src/edition/pack-opening/audio-context", () => ({
  packSpeaker: () => ({ rest: () => rests++, activate() {} }),
}))
const { IndexError } = await import("../../src/v3/api")
await mock.module("../../src/v3/api", () => ({
  IndexError,
  events: async () => ({ items: [], pages: 1 }),
  indexPoll: () => () => {},
  invalidateEvents() {},
  invalidateIndex() {},
  inventory: () => new Promise(() => {}),
  latestPool: () => null,
  latestPulls: () => null,
}))
await mock.module("../../src/v3/view", () => ({
  txLink: () => ({ href: "#", label: "Transaction" }),
}))
await mock.module("../../src/edition/machine", () => ({
  pullItem() {},
  openResultSheet() {},
}))
await mock.module("../../src/edition/ticker", () => ({
  ticker: () => ({ show() {}, note() {}, clear() {}, restrict() {} }),
}))
await mock.module("../../src/edition/purchase-result", () => ({
  purchaseResultCard(...[, , again, feeSignal]: Parameters<typeof purchaseResultCard>) {
    drawAgain.onclick = again
    resultFee = feeSignal
    return { content: new Element(), title: new Element(), showCheck() {} }
  },
}))
await mock.module("../../src/edition/sheet", () => ({
  topSheet: () => null,
  openSheet(_name: string, _content: unknown, options: { onClose(): void }) {
    let open = true
    const close = () => {
      if (!open) return
      open = false
      options.onClose()
    }
    resultSheet = {
      get isOpen() {
        return open
      },
      close,
      dispose: close,
    } as Sheet
    return resultSheet
  },
}))
await mock.module("../../src/toast", () => ({
  showToast(notice: Toast) {
    const entry = {
      ...notice,
      dismiss() {
        notice.onVisibility?.("dismissed")
        remove()
      },
    }
    const remove = () => {
      if (toast === entry) toast = undefined
    }
    notice.onDetail?.((detail) => {
      notice.detail = detail
    })
    notices.push(notice)
    toast = entry
    return remove
  },
}))
await mock.module("../../src/edition/purchase-source", () => ({
  savedPurchases: () => ({ results: [] }),
  async purchaseSource({ wallet, signal }: { wallet: string | null; signal: AbortSignal }) {
    loads++
    if (sourceFailures-- > 0) throw new Error("Fixture source import failed")
    if (authenticated && sourceReady) await sourceReady
    const services = {
      async readPool() {
        if (pool === "unreadable") throw new Error("Fixture pool unreadable")
        return poolAnswer ?? pool
      },
      readIntake: async () => "open",
      async readCost() {
        if (feeUnreadable) throw new Error("Fixture fee unreadable")
        return 3_000_000
      },
      canPay: async () => funded,
      embeddedSession: () => true,
      async buy({ canStart, walletOpens, signed, submitted, hideWalletUI }) {
        if (!(await canStart({ signal }))) return "abandoned"
        quotes++
        if (outdated) return "reload"
        if (unprepared) {
          pool = "busy"
          return "unprepared"
        }
        walletOpens()
        signatures++
        hidden.push(hideWalletUI())
        if (answering) await answering
        if (signatureFailure) return signatureFailure
        signed(signature, ticket)
        submitted({ ticket, signature, signedAt: performance.now(), accepted: accepted.promise })
        return sending
      },
      async readPurchase() {
        reads++
        return read()
      },
    } satisfies PurchaseServices<SavedPurchase>
    return {
      start: wallet && restoredPurchase ? { own: restoredPurchase } : {},
      services,
      checkBlock: async () => null,
      indexDelivery: async () => {},
    }
  },
}))
await mock.module("../../src/edition/pack-opening/opening", () => ({
  playOpening: opening,
  then(resolve: (module: { playOpening: typeof opening }) => void, reject: (error: Error) => void) {
    if (outage) reject(new Error("Fixture opening import failed"))
    else resolve({ playOpening: opening })
  },
}))
const { default: market } = await import("../../src/edition/market")
const { clearPurchaseToast } = await import("../../src/edition/purchase-toast")

async function boot() {
  market(page.signal)
  await settle()
}
beforeEach(() => {
  jest.useFakeTimers()
  page = new AbortController()
  doc = new Document()
  win = new EventTarget()
  location = new URL("https://example.test/?lang=en")
  let priorState: unknown = null
  Object.assign(globalThis, {
    document: doc,
    window: win,
    location,
    history: {
      state: null as unknown,
      pushState(state: unknown) {
        priorState = this.state
        this.state = state
      },
      replaceState(state: unknown) {
        this.state = state
      },
      back() {
        this.state = priorState
        win.dispatchEvent(new Event("popstate"))
      },
    },
    scrollX: 0,
    scrollY: 0,
    sessionStorage: { getItem: () => null, removeItem() {} },
    localStorage: { getItem: () => null, setItem() {} },
    Node: Element,
    Element,
    HTMLElement: Element,
    HTMLAnchorElement: Element,
    matchMedia: () => new EventTarget(),
    IntersectionObserver: class {
      observe() {}
      disconnect() {}
    },
    reportError() {},
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 16),
  })
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      async request(_key: string, claim: () => boolean) {
        await claiming
        return claim()
      },
    },
  })
  for (const id of ["m-action", "m-stage", "m-ev", "m-left", "m-recent", "m-fresh", "draw-bar"]) {
    const el = new Element()
    el.elements.set("button", new Element())
    el.elements.set(".network-cost dd", new Element())
    el.elements.set(".draw-cost-fee", new Element())
    el.elements.set("[role=status]", new Element())
    doc.elements.set(id, el)
  }
  sessionListeners = new Set()
  authenticated = true
  buyerId = scope.user
  wallet = connected
  reconnecting = Promise.withResolvers()
  connections = balanceReads = rests = 0
  signingIn = Promise.withResolvers()
  claiming = undefined
  balance = undefined
  funded = true
  sourceReady = undefined
  clearPurchaseToast()
  notices = []
  toast = undefined
  read = () => ({ stage: "drawing" })
  pool = "open"
  poolAnswer = undefined
  sourceFailures = loads = reads = signatures = seen = opens = deposits = 0
  restoredPurchase = undefined
  accepted = Promise.withResolvers()
  sending = Promise.resolve("sent")
  signatureFailure = answering = undefined
  unprepared = outdated = feeUnreadable = false
  quotes = 0
  amounts = undefined
  hidden = []
  drawAgain = new Element()
  resultFee = undefined
  outage = false
  mockOpening = undefined
  resultSheet = undefined
  holdResult = false
})
afterEach(async () => {
  page.abort()
  await settle()
  jest.useRealTimers()
})

test("returning to the draw page replaces its session subscriptions", async () => {
  await boot()
  const initial = sessionListeners.size
  for (let visit = 0; visit < 2; visit++) {
    page.abort()
    await settle()
    expect(sessionListeners.size).toBe(0)
    page = new AbortController()
    await boot()
    expect(sessionListeners.size).toBe(initial)
  }
})

async function begin(beforeDraw?: () => void) {
  await boot()
  beforeDraw?.()
  await draw()
  accepted.resolve(true)
  await settle()
}

async function afterRead(readNext: () => PurchaseRead<SavedPurchase>) {
  read = readNext
  await time()
}

for (const stage of ["visible", "closing", "closed", "hidden", "fallback", "restored"] as const) {
  for (const outcome of ["refused", "expired", "refunded", "unread", "delivered"] as const) {
    test(`${stage} × ${outcome}: the purchase is kept and the buyer can continue`, async () => {
      outage = stage === "fallback"
      visibility(stage === "hidden")
      await begin()
      expect(signatures).toBe(1)
      if (stage === "closing" || stage === "closed") mockOpening!.startClose("closed")
      if (stage === "closed") mockOpening!.end()
      if (stage === "restored") {
        visibility(true)
        win.dispatchEvent(new Event("pagehide"))
        visibility(false)
      }
      await settle()

      switch (outcome) {
        case "refused":
          await afterRead(() => ({ refused: true, ...receipt }))
          break
        case "expired":
          await afterRead(() => ({ notReceived: true, ...receipt }))
          break
        case "refunded":
          await afterRead(() => ({ stage: "refunding" }))
          break
        case "unread":
          await afterRead(() => {
            throw new Error("Fixture purchase unreadable")
          })
          await time()
          if (stage === "visible") {
            mockOpening!.startClose("unread")
            mockOpening!.end()
          }
          break
        case "delivered":
          await afterRead(delivered)
          break
      }
      if (stage === "closing") mockOpening!.end()
      if (stage === "hidden") visibility(false)
      await settle()
      if (stage === "hidden" && outcome === "unread") {
        mockOpening!.startClose("unread")
        mockOpening!.end()
        await settle()
      }

      expect(signatures).toBe(1)
      if (stage === "fallback") expect(lifted()).toBe(false)
      if (outcome === "refunded") {
        expect(headlines()).toEqual([returning])
        expect(lifted()).toBe(false)
        await afterRead(() => ({ refunded: { paid: 120_000, signature }, ...receipt }))
        expect(headlines()).toEqual([returning, refunded])
      } else if (outcome === "unread") {
        expect(headlines()).toEqual([unknown])
        await draw()
        expect(signatures).toBe(1)
        return
      } else if (outcome === "delivered") {
        if (stage === "closing" || stage === "closed" || stage === "restored") {
          expect(headlines()).toEqual([ready])
          expect(seen).toBe(0)
          await draw()
          expect(signatures).toBe(1)
        } else expect(headlines()).toEqual([])
        expect(seen).toBe(1)
        resultSheet?.close()
      } else expect(headlines()).toEqual([failed])

      read = () => ({ stage: "drawing" })
      await draw()
      expect(signatures).toBe(2)
    })
  }
}

test("an unread exit announces the coin that arrived during its animation", async () => {
  await begin()
  mockOpening!.startClose("unread")
  await afterRead(delivered)
  mockOpening!.end()
  await settle()
  expect(headlines()).toEqual([ready])
  await draw()
  expect(seen).toBe(1)
  expect(signatures).toBe(1)
})

test("without a seen result a card dismissed during handoff can be reopened", async () => {
  holdResult = true
  await begin()
  await afterRead(delivered)
  expect(resultSheet?.isOpen).toBe(true)
  expect(seen).toBe(0)
  resultSheet?.close()
  mockOpening!.end()
  await settle()
  expect(headlines()).toEqual([ready])
  holdResult = false
  await draw()
  expect(seen).toBe(1)
  expect(signatures).toBe(1)
})

test("the first Back keeps the pack, and one more on the same page releases it without losing the result", async () => {
  await begin(() => {
    history.replaceState({ lusterPage: 1 }, "")
    history.pushState({ lusterPack: 1 }, "")
  })
  const opening = mockOpening!
  history.back()
  await settle()
  expect(mockOpening).toBe(opening)
  expect(opening.visible).toBe(true)
  location.hash = "#content"
  win.dispatchEvent(new Event("popstate"))
  await afterRead(delivered)
  expect(headlines()).toEqual([ready])
  await draw()
  expect(seen).toBe(1)
  expect(signatures).toBe(1)
})

/** A press whose purchase waits for the balance, the last read before its quote. */
async function prepare() {
  const read = Promise.withResolvers<boolean>()
  funded = read.promise
  await boot()
  await draw()
  expect(lifted()).toBe(true)
  return async () => {
    read.resolve(true)
    await settle()
  }
}

test.each([
  ["Back to another page", 0, () => traverse("/profile")],
  ["a link to another page", 0, () => doc.dispatchEvent(new Event("luster-leave"))],
  ["Back within the page", 1, () => traverse("/?lang=en#content")],
] as const)("%s during the preparation leads to %i signatures", async (_, expected, move) => {
  const finish = await prepare()
  move()
  await finish()
  expect(signatures).toBe(expected)
  expect(lifted()).toBe(expected === 1)
})

test.each([
  ["taken back", 1],
  ["shown", 0],
] as const)(
  "a menu page pressed during the preparation holds the signature until it is %s",
  async (end, expected) => {
    const finish = await prepare()
    pressMenu("/market")
    await finish()
    expect(signatures).toBe(0)
    if (end === "shown") page.abort()
    pressMenu(null)
    await settle()
    expect(signatures).toBe(expected)
  },
)

test("Back to another page ends a purchase that a menu press holds, before the page hears of it", async () => {
  const finish = await prepare()
  pressMenu("/market")
  await finish()
  // The browser changes the address first, then the menu lets go of its press ahead of this page's own listener.
  location.href = new URL("/profile", location.href).href
  pressMenu(null)
  await settle()
  expect(quotes).toBe(0)
  expect(signatures).toBe(0)
  traverse("/profile")
  await settle()
  expect(signatures).toBe(0)
  expect(lifted()).toBe(false)
})

test("a purchase the wallet was asked to sign goes on after Back to another page", async () => {
  const answer = Promise.withResolvers<void>()
  answering = answer.promise
  await boot()
  await draw()
  expect(signatures).toBe(1)
  traverse("/profile")
  answer.resolve()
  await time(700)
  await afterRead(delivered)
  expect(headlines()).toEqual([ready])
  expect(signatures).toBe(1)
})

test.each([
  ["refusal", () => ({ refused: true, ...receipt }) as const, failed],
  ["expiry", () => ({ notReceived: true, ...receipt }) as const, failed],
  ["refund", () => ({ refunded: { paid: 120_000, signature }, ...receipt }), refunded],
] as const)(
  "the %s notice survives Back while the old purchase flow is active",
  async (_, read, title) => {
    await begin()
    mockOpening!.startClose("closed")
    mockOpening!.end()
    await settle()
    location.pathname = "/profile"
    win.dispatchEvent(new Event("popstate"))
    await afterRead(read)
    expect(headlines()).toEqual([title])
    expect(opens).toBe(1)
    expect(signatures).toBe(1)
  },
)

test("leaving with the pack open still announces a refusal from the active purchase", async () => {
  await begin()
  location.pathname = "/profile"
  win.dispatchEvent(new Event("popstate"))
  await afterRead(() => ({ refused: true, ...receipt }))
  expect(headlines()).toEqual([failed])
  expect(seen).toBe(0)
  expect(signatures).toBe(1)
})

test.each(["pack open", "acceptance pending"] as const)(
  "a coin delivered between Back and Forward can be opened without signing again (%s)",
  async (stage) => {
    if (stage === "pack open") await begin()
    else {
      await boot()
      await draw()
    }
    location.pathname = "/profile"
    win.dispatchEvent(new Event("popstate"))
    if (stage === "acceptance pending") await time(700)
    await afterRead(delivered)
    expect(headlines()).toEqual([ready])
    expect(opens).toBe(stage === "pack open" ? 1 : 0)
    expect(seen).toBe(0)
    location.pathname = "/"
    win.dispatchEvent(new Event("popstate"))
    await draw()
    expect(seen).toBe(1)
    expect(signatures).toBe(1)
  },
)

test("the fallback still presents the purchase after switching the page language", async () => {
  outage = true
  await begin()
  expect(opens).toBe(0)
  location.searchParams.set("lang", "ja")
  doc.dispatchEvent(new Event("luster-display"))
  await afterRead(delivered)
  expect(seen).toBe(1)
  expect(signatures).toBe(1)
})

test("fallback does not show or mark a result seen before the page becomes visible", async () => {
  outage = true
  await begin()
  expect(opens).toBe(0)
  visibility(true)
  await afterRead(delivered)
  expect(resultSheet).toBeUndefined()
  expect(seen).toBe(0)
  visibility(false)
  await settle()
  expect(resultSheet?.isOpen).toBe(true)
  expect(seen).toBe(1)
  expect(signatures).toBe(1)
})

test("after a failed purchase source a press retries and signs at most once", async () => {
  sourceFailures = 1
  await boot()
  expect(loads).toBe(1)
  expect(signatures).toBe(0)
  await Promise.all([draw(), draw(), draw()])
  expect(loads).toBe(2)
  expect(signatures).toBe(1)
})

for (const origin of ["source retry", "sign-in", "linked draw"] as const) {
  for (const availability of ["busy", "open"] as const) {
    test(`a direct press during the balance wait consumes the ${origin} intent when the pool is ${availability}`, async () => {
      const balanceRead = Promise.withResolvers<number>()
      balance = balanceRead.promise
      switch (origin) {
        case "source retry":
          sourceFailures = 1
          await boot()
          await draw()
          break
        case "sign-in": {
          authenticated = false
          await boot()
          await draw()
          const sourceRead = Promise.withResolvers<void>()
          sourceReady = sourceRead.promise
          authenticated = true
          publishSession()
          signingIn.resolve()
          await settle()
          sourceRead.resolve()
          await settle()
          break
        }
        case "linked draw":
          claiming = balanceRead.promise.then(() => {})
          linkDraw(scope)
          await boot()
          break
      }
      expect(signatures).toBe(0)
      pool = availability
      await draw()
      const expectedSignatures = availability === "busy" ? 0 : 1
      expect(signatures).toBe(expectedSignatures)
      if (availability === "busy") expect(headlines()).toEqual(["Someone is drawing"])
      pool = "open"
      balanceRead.resolve(100_000_000)
      await settle()
      expect(signatures).toBe(expectedSignatures)
    })
  }
}

for (const seen of [true, false])
  test(`a press ${seen ? "beside its price and fee goes from the button to the pack without a wallet screen" : "without its fee on screen keeps the wallet screen"}`, async () => {
    amounts = { price: 120_000, cost: seen ? 3_000_000 : null }
    await boot()
    await draw()
    expect(hidden).toEqual([seen])
    expect(signatures).toBe(1)
    // From the press to the pack the button, the lift and the silence stay as they are.
    expect(button().textContent).toBe("Draw now")
    expect(button().attributes.has("aria-disabled")).toBe(false)
    expect(spoken()).toBe("")
    expect(lifted()).toBe(true)
    expect(opens).toBe(0)
    accepted.resolve(true)
    await settle()
    expect(opens).toBe(1)
    expect(headlines()).toEqual([])
    await draw()
    expect(signatures).toBe(1)
  })

test("handles sign-in updates (22)", async () => {
  await begin()
  await afterRead(delivered)
  expect(resultSheet?.isOpen).toBe(true)
  const stale = drawAgain.onclick!
  const before = quotes
  read = () => ({ stage: "drawing" })
  buyerId = "another user"
  publishSession()
  await settle()
  expect(resultSheet?.isOpen).toBe(false)
  let readButton = false
  stale({
    get currentTarget() {
      readButton = true
      return drawAgain
    },
    isTrusted: false,
  } as unknown as MouseEvent)
  await settle()
  expect(readButton).toBe(false)
  expect(quotes).toBe(before)
  expect(signatures).toBe(1)
})

for (const twice of [false, true])
  test(`Draw again uses the amounts at the ${twice ? "second" : "first"} press`, async () => {
    await begin()
    await afterRead(delivered)
    expect(resultSheet?.isOpen).toBe(true)
    expect(resultFee?.aborted).toBe(false)
    amounts = { price: 120_000, cost: 3_000_000 }
    read = () => ({ stage: "drawing" })
    drawAgain.click()
    if (twice) drawAgain.click()
    await settle()
    expect(resultSheet?.isOpen).toBe(false)
    expect(hidden).toEqual([false, !twice])
    expect(signatures).toBe(2)
  })

for (const [missing, atPress] of [
  ["neither its price nor its fee", undefined],
  ["no price", { price: null, cost: 3_000_000 }],
  ["no fee", { price: 120_000, cost: null }],
] as const)
  test(`Draw again keeps the wallet screen with ${missing} on screen`, async () => {
    amounts = { price: 120_000, cost: 3_000_000 }
    await begin()
    await afterRead(delivered)
    amounts = atPress
    drawAgain.click()
    await settle()
    // What the first press showed does not count for the second.
    expect(hidden).toEqual([true, false])
  })

for (const from of ["another page", "the result"] as const)
  for (const readable of [true, false])
    test(`a press from ${from} beside a dash for its fee ${readable ? "reads it and keeps the wallet screen" : "signs nothing and says so when it stays unreadable"}`, async () => {
      const dash = { price: 120_000, cost: null }
      if (from === "another page") {
        feeUnreadable = !readable
        linkDraw(scope, true, dash)
        await boot()
      } else {
        amounts = { price: 120_000, cost: 3_000_000 }
        await begin()
        await afterRead(delivered)
        feeUnreadable = !readable
        amounts = dash
        drawAgain.click()
        await settle()
      }
      const before = from === "the result" ? [true] : []
      expect(hidden).toEqual(readable ? [...before, false] : before)
      expect(quotes).toBe(hidden.length)
      expect(headlines()).toEqual(readable ? [] : ["Can’t check now"])
      expect(button().attributes.has("aria-disabled")).toBe(false)
      if (readable) return
      expect(lifted()).toBe(false)
      feeUnreadable = false
      await time(100_000)
      // The old press does not come back when the fee does.
      expect(quotes).toBe(before.length)
      await draw()
      expect(hidden).toEqual([...before, false])
    })

test("the unselected wallet keeps Draw now steady and continues one press after connecting", async () => {
  wallet = { ...noWallet, kind: "unselected" }
  await boot()
  await draw()
  expect(connections).toBe(1)
  expect(signatures).toBe(0)
  expect(button().textContent).toBe("Draw now")
  expect(button().attributes.has("aria-disabled")).toBe(false)
  await draw()
  await time(100_000)
  expect(connections).toBe(1)
  expect(signatures).toBe(0)
  expect(headlines()).toEqual([])
  reconnecting.resolve("connected")
  await settle()
  expect(signatures).toBe(1)
  expect(button().textContent).toBe("Draw now")
  await draw()
  expect(signatures).toBe(1)
})

test("selecting a wallet with an unfinished draw resumes it without signing a new purchase", async () => {
  wallet = { ...noWallet, kind: "unselected" }
  restoredPurchase = { stage: "sent", paid: 120_000, ticket, signature }
  read = delivered
  await boot()
  await draw()
  reconnecting.resolve("connected")
  await settle()
  expect(opens).toBe(1)
  expect(seen).toBe(1)
  expect(signatures).toBe(0)
  expect(lifted()).toBe(false)
})

test("the pack stays lifted from wallet selection through the new purchase source and balance reads", async () => {
  wallet = { ...noWallet, kind: "unselected" }
  const source = Promise.withResolvers<void>()
  const funds = Promise.withResolvers<boolean>()
  await boot()
  await draw()
  expect(lifted()).toBe(true)
  sourceReady = source.promise
  balance = funds.promise.then(() => 100_000_000)
  funded = funds.promise
  reconnecting.resolve("connected")
  await settle()
  expect(loads).toBe(2)
  expect(signatures).toBe(0)
  expect(lifted()).toBe(true)
  source.resolve()
  await settle()
  expect(signatures).toBe(0)
  expect(lifted()).toBe(true)
  funds.resolve(true)
  await settle()
  expect(signatures).toBe(1)
  expect(lifted()).toBe(true)
  accepted.resolve(true)
  await settle()
  expect(opens).toBe(1)
})

for (const waitingFor of ["purchase source", "balance"] as const) {
  test(`Back while the selected wallet waits for the ${waitingFor} cancels the draw before Forward`, async () => {
    wallet = { ...noWallet, kind: "unselected" }
    const source = Promise.withResolvers<void>()
    const funds = Promise.withResolvers<number>()
    await boot()
    await draw()
    sourceReady = source.promise
    balance = funds.promise
    reconnecting.resolve("connected")
    await settle()
    if (waitingFor === "balance") {
      source.resolve()
      await settle()
    }
    expect(balanceReads).toBe(Number(waitingFor === "balance"))
    expect(lifted()).toBe(true)
    const before = rests

    traverse("/profile")
    source.resolve()
    funds.resolve(100_000_000)
    await settle()
    traverse("/")
    expect(lifted()).toBe(false)
    expect(rests - before).toBe(1)
    expect(signatures).toBe(0)
    publishSession()
    await settle()
    expect(signatures).toBe(0)
    expect(lifted()).toBe(false)
    expect(rests - before).toBe(1)

    await draw()
    await draw()
    expect(signatures).toBe(1)
  })
}

test("a wallet connection completed on another path cannot continue the old press", async () => {
  wallet = { ...noWallet, kind: "unselected" }
  await boot()
  await draw()
  const before = rests
  traverse("/profile")
  reconnecting.resolve("connected")
  await settle()
  expect(lifted()).toBe(false)
  expect(rests - before).toBe(1)
  expect(signatures).toBe(0)
  traverse("/")
  publishSession()
  await settle()
  expect(signatures).toBe(0)
  await draw()
  expect(signatures).toBe(1)
})

test("destroying the market during a wallet handoff lowers the pack and stops its sound", async () => {
  wallet = { ...noWallet, kind: "unselected" }
  const source = Promise.withResolvers<void>()
  await boot()
  await draw()
  sourceReady = source.promise
  reconnecting.resolve("connected")
  await settle()
  expect(lifted()).toBe(true)
  const before = rests
  page.abort()
  source.resolve()
  await settle()
  expect(lifted()).toBe(false)
  expect(rests - before).toBe(1)
  expect(signatures).toBe(0)
})

test("history changes to the query or hash keep the wallet handoff on the same path", async () => {
  wallet = { ...noWallet, kind: "unselected" }
  await boot()
  await draw()
  const before = rests
  traverse("/?lang=ja")
  traverse("/?lang=ja#m-action")
  expect(lifted()).toBe(true)
  expect(rests - before).toBe(0)
  reconnecting.resolve("connected")
  await settle()
  expect(signatures).toBe(1)
})

test("a linked draw continues through sign-in and wallet selection on the same page", async () => {
  authenticated = false
  wallet = { ...noWallet, kind: "unselected" }
  linkDraw(null)
  await boot()
  expect(connections).toBe(0)
  authenticated = true
  publishSession()
  signingIn.resolve()
  await settle()
  expect(connections).toBe(1)
  expect(signatures).toBe(0)
  reconnecting.resolve("connected")
  await settle()
  expect(signatures).toBe(1)
})

test("a signature that times out after another buyer signs in tells that buyer nothing", async () => {
  const answer = Promise.withResolvers<void>()
  answering = answer.promise
  signatureFailure = "signatureTimeout"
  await boot()
  await draw()
  expect(signatures).toBe(1)
  buyerId = "another user"
  publishSession()
  await settle()
  answer.resolve()
  await settle()
  expect(headlines()).toEqual([])
})

test("the pack comes down when another buyer replaces the selected wallet during loading", async () => {
  wallet = { ...noWallet, kind: "unselected" }
  await boot()
  await draw()
  const source = Promise.withResolvers<void>()
  sourceReady = source.promise
  reconnecting.resolve("connected")
  await settle()
  expect(lifted()).toBe(true)
  buyerId = "another buyer"
  wallet = { ...noWallet, kind: "unselected" }
  sourceReady = undefined
  publishSession()
  expect(lifted()).toBe(false)
  source.resolve()
  await settle()
  expect(lifted()).toBe(false)
  expect(signatures).toBe(0)
})

for (const outcome of ["cancelled", "unavailable", "mismatch"] as const) {
  test(`the pack comes down when wallet selection ends as ${outcome}`, async () => {
    wallet = { ...noWallet, kind: "unselected" }
    await boot()
    await draw()
    expect(lifted()).toBe(true)
    reconnecting.resolve(outcome)
    await settle()
    expect(lifted()).toBe(false)
    expect(signatures).toBe(0)
  })
}

const input = (type: string, detail = {}) =>
  doc.dispatchEvent(Object.assign(new Event(type), detail))
for (const [name, act, hidden] of [
  ["a pointer", () => input("pointerdown"), true],
  ["no input at all", () => {}, false],
  ["a key after a pointer", () => (input("pointerdown"), input("keydown", { key: "a" })), false],
  [
    "a shortcut after a pointer",
    () => (input("pointerdown"), input("keydown", { key: "Meta", metaKey: true })),
    true,
  ],
  [
    "a screen reader whose press adds a pointer",
    () => (input("pointerdown"), input("click", { detail: 0 })),
    false,
  ],
  ["a click by a pointer", () => (input("pointerdown"), input("click", { detail: 1 })), true],
] as const) {
  test(`focus the page moves after ${name} ${hidden ? "hides" : "keeps"} its frame`, async () => {
    signatureFailure = "signatureTimeout"
    await boot()
    act()
    await draw()
    expect(doc.activeElement).toBe(button())
    expect(button().attributes.has("data-pack-pointer-focus")).toBe(hidden)
  })
}

for (const pointer of [true, false]) {
  test(`a draw linked by ${pointer ? "a pointer" : "a key"} on another page carries how it was pressed`, async () => {
    signatureFailure = "signatureTimeout"
    linkDraw(scope, pointer)
    await boot()
    expect(signatures).toBe(1)
    expect(button().attributes.has("data-pack-pointer-focus")).toBe(pointer)
  })
}

for (const [cancelled, text] of [
  ["wallet selection", "Wallet not connected. Nothing was sent."],
  ["the signature", "Signature cancelled. Nothing was sent."],
] as const) {
  test(`cancelling ${cancelled} is only read out, once for each press`, async () => {
    if (cancelled === "the signature") signatureFailure = "cancelled"
    else wallet = { ...noWallet, kind: "unselected" }
    await boot()
    expect(spoken()).toBe("")
    for (const press of [1, 2]) {
      reconnecting = Promise.withResolvers()
      button().click()
      await Promise.resolve()
      expect(spoken()).toBe("")
      reconnecting.resolve("cancelled")
      await settle()
      expect(spoken()).toBe(text)
      expect(cancelled === "the signature" ? signatures : connections).toBe(press)
    }
    await time()
    expect(spoken()).toBe(text)
    expect(headlines()).toEqual([])
    expect(button().textContent).toBe("Draw now")
    expect(button().attributes.has("aria-disabled")).toBe(false)
    signatureFailure = undefined
    reconnecting = Promise.withResolvers()
    await draw()
    expect(spoken()).toBe("")
  })
}

for (const outcome of [
  "source failure",
  "signatureTimeout",
  "signatureExpired",
  "low balance",
] as const) {
  test(`the pack comes down after wallet selection on ${outcome}`, async () => {
    wallet = { ...noWallet, kind: "unselected" }
    await boot()
    await draw()
    expect(lifted()).toBe(true)
    if (outcome === "source failure") sourceFailures = 1
    else if (outcome === "low balance") funded = false
    else signatureFailure = outcome
    reconnecting.resolve("connected")
    await settle()
    expect(lifted()).toBe(false)
    expect(deposits).toBe(Number(outcome === "low balance"))
    expect(signatures).toBe(Number(!!signatureFailure))
    expect(opens).toBe(0)
  })
}

test("after the purchase source loads again only a new press starts a purchase", async () => {
  wallet = { ...noWallet, kind: "unselected" }
  sourceFailures = 1
  await boot()
  const source = Promise.withResolvers<void>()
  sourceReady = source.promise
  await draw()
  source.reject(new Error("Fixture source import failed"))
  await settle()
  expect(headlines()).toEqual(["Can’t check now"])
  expect(signatures).toBe(0)

  // The same screen loads the source again once the wallet is there.
  sourceReady = undefined
  wallet = connected
  publishSession()
  await time(5_000)
  expect(loads).toBe(3)
  expect(balanceReads).toBeGreaterThan(0)
  expect(signatures).toBe(0)
  expect(doc.getElementById("m-action")!.dataset.purchaseStep).toBe("ready")
  await draw()
  expect(signatures).toBe(1)
})

test("repeated purchase source failures answer each press without signing", async () => {
  sourceFailures = 3
  await boot()
  expect(headlines()).toEqual([])
  await draw()
  expect(loads).toBe(2)
  expect(signatures).toBe(0)
  expect(headlines()).toEqual(["Can’t check now"])
  toast!.dismiss()
  await draw()
  expect(loads).toBe(3)
  expect(signatures).toBe(0)
  expect(headlines()).toEqual(["Can’t check now", "Can’t check now"])
})

test("a linked press that waited 30 seconds for its purchase source is answered without a signature", async () => {
  const source = Promise.withResolvers<void>()
  sourceReady = source.promise
  linkDraw(scope)
  await boot()
  await time(30_000)
  source.resolve()
  await settle()
  expect(signatures).toBe(0)
  expect(lifted()).toBe(false)
  expect(headlines()).toEqual(["Can’t check now"])
  await draw()
  expect(signatures).toBe(1)
})

test("a late acceptance cannot reopen a pack the buyer already closed", async () => {
  await boot()
  await draw()
  await time(700)
  mockOpening!.startClose("closed")
  mockOpening!.end()
  await settle()
  accepted.resolve(true)
  await settle()
  expect(opens).toBe(1)
  await draw()
  expect(opens).toBe(2)
  expect(signatures).toBe(1)
})

test("the draw stays available for the unseen last coin after its notice is dismissed", async () => {
  await begin()
  mockOpening!.startClose("closed")
  mockOpening!.end()
  await settle()
  pool = "soldOut"
  await afterRead(delivered)
  await time(5_000)
  toast!.dismiss()
  expect(button().textContent).toBe("Draw now")
  await draw()
  expect(seen).toBe(1)
  expect(signatures).toBe(1)
  expect(button().textContent).toBe("All coins drawn")
})

test("refusal cancels the 600 ms opening before the next condition read answers", async () => {
  const sent = Promise.withResolvers<BuyOutcome>()
  sending = sent.promise
  await boot()
  await draw()
  poolAnswer = new Promise(() => {})
  sent.resolve("refused")
  await settle()
  expect(headlines()).toEqual([failed])
  expect(notices[0]?.detail).not.toContain("You can draw again.")
  await time(700)
  expect(opens).toBe(0)
  await draw()
  expect(signatures).toBe(1)
})

test("the refused retry stays guarded through the second slow condition read", async () => {
  sending = Promise.resolve("refused")
  await boot()
  await draw()
  const read = Promise.withResolvers<"open">()
  poolAnswer = read.promise
  // The first read of this draw also needs an answer.
  const attempt = Promise.withResolvers<BuyOutcome>()
  sending = attempt.promise
  await draw()
  read.resolve("open")
  await settle()
  expect(signatures).toBe(2)
  const recheck = Promise.withResolvers<"open">()
  poolAnswer = recheck.promise
  attempt.resolve("refused")
  await settle()
  expect(headlines()).toEqual([failed, failed])
  expect(notices.at(-1)?.detail).not.toContain("You can draw again.")
  await draw()
  expect(signatures).toBe(2)
  recheck.resolve("open")
  await settle()
  await draw()
  expect(signatures).toBe(2)
  expect(notices.at(-1)?.detail).toContain("You can draw again.")
})

test("an unprepared quote reports a newly busy pool for that press", async () => {
  unprepared = true
  await boot()
  await draw()
  expect(headlines()).toEqual(["Someone is drawing"])
  expect(signatures).toBe(0)
})

test("a page out of date keeps its button and tells each press how to reload, without a purchase", async () => {
  outdated = true
  await boot()
  const reload = mock(() => {})
  Object.assign(location, { reload })
  const before = { text: button().textContent, attributes: new Map(button().attributes) }
  const looks = () => ({ text: button().textContent, attributes: button().attributes })
  await draw()
  expect(headlines()).toEqual(["This page is out of date"])
  expect(looks()).toEqual(before)
  await draw()
  expect(headlines()).toHaveLength(1)

  toast!.dismiss()
  await time(5_000)
  expect(headlines()).toHaveLength(1)
  await draw()
  expect(headlines()).toEqual(["This page is out of date", "This page is out of date"])
  expect(looks()).toEqual(before)
  expect(quotes).toBe(1)
  expect(signatures).toBe(0)

  expect(reload).not.toHaveBeenCalled()
  expect(toast!.action!.label).toBe("Reload this page")
  toast!.action!.run()
  expect(reload).toHaveBeenCalledTimes(1)
})

test("the busy notice does not return with a background pool read", async () => {
  await boot()
  pool = "busy"
  await draw()
  expect(headlines()).toEqual(["Someone is drawing"])
  pool = "open"
  await time(5_000)
  pool = "busy"
  await time(5_000)
  expect(headlines()).toEqual(["Someone is drawing"])
})

test("the refund notice stays while the page retries without another signature", async () => {
  await begin()
  await afterRead(() => ({ stage: "refunding" }))
  await afterRead(() => {
    throw new Error("Fixture refund unreadable")
  })
  await time()
  expect(headlines()).toEqual([returning])
  const before = reads
  await time(5_000)
  expect(reads).toBe(before + 1)
  expect(headlines()).toEqual([returning])
  expect(signatures).toBe(1)
})

test("Draw now repeats a dismissed unread notice while the opening module is unavailable", async () => {
  outage = true
  await begin()
  await afterRead(() => {
    throw new Error("Fixture purchase unreadable")
  })
  await time()
  expect(headlines()).toEqual([unknown])
  toast!.dismiss()
  await draw()
  expect(headlines()).toEqual([unknown, unknown])
  expect(signatures).toBe(1)
})
