import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test"
import { runInThisContext } from "node:vm"

import { renderToStaticMarkup } from "react-dom/server"

import {
  accountAtDrawPress,
  bindFirstDrawWallet,
  claimLinkedDraw,
  discardLinkedDraw,
  drawAccountKey,
  drawDeadline,
  drawIntentKey,
  drawTab,
  pressIsCurrent,
  rememberDrawAccount,
  rememberTabAccount,
  routeLinkedDraw,
  sameDrawAccount,
  tabAccountKey,
  takeLinkedDraw,
  type DrawAccount,
  type DrawPress,
  type LinkedDraw,
} from "../src/edition/draw-intent"
import {
  drawIntentSettings,
  freeDrawIntentScript,
  installFreeDrawIntent,
  type ObservedDrawAccount,
} from "../src/edition/free-draw-intent"
import type { ShownDrawAmounts } from "../src/gacha/draw-wallet-ui"
import { memoryStorage, tabLocks } from "./purchase-fixture"

const account = { user: "buyer", address: "wallet" }

test("an early press uses the last complete account only until logout", () => {
  const storage = memoryStorage()
  const writes = { ...storage, removeItem: (key: string) => void storage.values.delete(key) }
  const beforeReady = () => accountAtDrawPress(undefined, storage.getItem(drawAccountKey), false)
  expect(beforeReady()).toBeUndefined()
  rememberDrawAccount(account, writes)
  expect(sameDrawAccount(beforeReady()!, account)).toBe(true)
  expect(sameDrawAccount(beforeReady()!, { ...account, address: "different wallet" })).toBe(false)
  expect(sameDrawAccount(beforeReady()!, { ...account, user: "different buyer" })).toBe(false)
  rememberDrawAccount(null, writes)
  expect(beforeReady()).toBeUndefined()
  expect(accountAtDrawPress(undefined, storage.getItem(drawAccountKey), true)).toBeNull()
})

test("a press made while the first wallet is created keeps that wallet when it is replaced", () => {
  const press: DrawPress = { at: 1_000, account: { user: "buyer", address: null } }
  expect(bindFirstDrawWallet(press, null)).toBe(false)
  expect(bindFirstDrawWallet(press, { user: "another buyer", address: "wallet" })).toBe(false)
  expect(bindFirstDrawWallet(press, account)).toBe(true)
  expect(bindFirstDrawWallet(press, { ...account, address: "replacement" })).toBe(false)
  expect(press.account).toEqual(account)
  expect(sameDrawAccount(press.account!, { ...account, address: "replacement" })).toBe(false)
})

test("a signed-in press is bounded by its wallet, user and 30 seconds", () => {
  const press = { account, at: 1_000 }
  expect(pressIsCurrent(press, 30_999)).toBe(true)
  expect(pressIsCurrent(press, 31_000)).toBe(false)
  expect(sameDrawAccount(account, { user: "another buyer", address: account.address })).toBe(false)
  expect(sameDrawAccount(account, { user: account.user, address: "another wallet" })).toBe(false)
  expect(sameDrawAccount(account, { ...account })).toBe(true)
})

test("a draw keeps its unused time after waiting for the connection it opened", () => {
  const press = { account, at: 1_000 }
  const waited = 75_000
  expect(pressIsCurrent(press, 105_999, waited)).toBe(true)
  expect(pressIsCurrent(press, 106_000, waited)).toBe(false)
  expect(pressIsCurrent(press, 31_000)).toBe(false)
})

test("a guest press lasts at most five minutes from the original button", () => {
  const press = { account: null, at: 1_000 }
  expect(pressIsCurrent(press, 999)).toBe(false)
  expect(pressIsCurrent(press, 300_999)).toBe(true)
  expect(pressIsCurrent(press, 301_000, 75_000)).toBe(false)
})

test("signing out clears an earlier signed-in press without clearing a guest's press", () => {
  const descriptors = {
    document: Object.getOwnPropertyDescriptor(globalThis, "document"),
    sessionStorage: Object.getOwnPropertyDescriptor(globalThis, "sessionStorage"),
  }
  const storage = memoryStorage()
  const guest = { account: null, id: "guest" }
  const tab: { linkedDraw?: object } = { linkedDraw: guest }
  try {
    Object.defineProperty(globalThis, "document", { configurable: true, value: tab })
    Object.defineProperty(globalThis, "sessionStorage", {
      configurable: true,
      value: { ...storage, removeItem: (key: string) => void storage.values.delete(key) },
    })
    storage.setItem(drawIntentKey, JSON.stringify(guest))
    discardLinkedDraw("signedIn")
    expect(tab.linkedDraw).toBe(guest)
    expect(storage.getItem(drawIntentKey)).not.toBeNull()

    delete tab.linkedDraw
    storage.setItem(drawIntentKey, JSON.stringify({ account, id: "member" }))
    discardLinkedDraw("signedIn")
    expect(storage.getItem(drawIntentKey)).toBeNull()
  } finally {
    for (const name of ["document", "sessionStorage"] as const) {
      const descriptor = descriptors[name]
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
})

const origin = "https://luster.test"
const coin = origin + "/coins/10"
class Link {
  readonly href = origin + "/"
  constructor(
    readonly draws: boolean,
    readonly target = "",
  ) {}
  closest() {
    return this
  }
  hasAttribute(name: string) {
    return this.draws && name === "data-free-draw"
  }
}
class Button extends Link {
  constructor() {
    super(false)
  }
}

function targetEvent<T extends Event>(event: T, target: Link): T {
  Object.defineProperty(event, "target", { value: target })
  return event
}

/** What the page does with a click on its way from window to document. "stop" keeps it from document. */
type Listen = (event: MouseEvent) => "stop" | void

/** One tab whose pages each load as a new document. */
async function withTab(
  run: (tab: {
    load: (href: string, referrer?: string, shown?: ShownDrawAmounts) => void
    route: (href: string) => void
    down: (link: Link) => void
    press: (link: Link, click?: Partial<PointerEvent>, listen?: Listen) => Promise<MouseEvent>
    saved: () => LinkedDraw | null
  }) => void | Promise<void>,
) {
  const session = memoryStorage()
  const local = memoryStorage()
  rememberDrawAccount(account, { ...local, removeItem() {} })
  const names = [
    "document",
    "location",
    "window",
    "addEventListener",
    "scrollY",
    "sessionStorage",
    "localStorage",
    "Element",
    "HTMLButtonElement",
  ]
  const previous = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name))
  const define = (values: Record<string, unknown>) => {
    for (const [name, value] of Object.entries(values))
      Object.defineProperty(globalThis, name, { configurable: true, value })
  }
  const navigation = spyOn(performance, "getEntriesByType").mockReturnValue([
    { type: "navigate" } as unknown as PerformanceEntry,
  ])
  try {
    define({
      Element: Link,
      HTMLButtonElement: Button,
      localStorage: local,
      sessionStorage: {
        ...session,
        removeItem: (key: string) => void session.values.delete(key),
      },
    })
    await run({
      /** Without amounts, the wallet shell has not mounted yet. */
      load(href, referrer = "", shown) {
        const documentElement = { dataset: { sessionHint: "in" } }
        const window = new EventTarget()
        define({
          document: Object.assign(new EventTarget(), { documentElement, referrer }),
          location: new URL(href),
          window,
          addEventListener: window.addEventListener.bind(window),
          scrollY: 0,
        })
        if (shown)
          installFreeDrawIntent(
            drawIntentSettings,
            () => account,
            () => shown,
          )
        else installFreeDrawIntent(drawIntentSettings)
      },
      /** The router moves on without a new document. */
      route: (href) => define({ location: new URL(href) }),
      down(link) {
        const event = Object.assign(new Event("pointerdown"), {
          button: 0,
          isPrimary: true,
          pointerId: 1,
        })
        window.dispatchEvent(targetEvent(event, link))
      },
      async press(link, click, listen) {
        const event = Object.assign(new Event("click", { cancelable: true }), {
          button: 0,
          detail: 1,
          ...click,
        }) as MouseEvent
        window.dispatchEvent(targetEvent(event, link))
        // A browser runs microtasks between two listeners of a click.
        await Promise.resolve()
        if (listen?.(event) !== "stop") document.dispatchEvent(event)
        return event
      },
      saved: () => JSON.parse(session.getItem(drawIntentKey) ?? "null"),
    })
  } finally {
    navigation.mockRestore()
    for (const [index, name] of names.entries()) {
      const descriptor = previous[index]
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
}

for (const [index, next] of [
  { ...account, user: "next" },
  { ...account, address: "next" },
].entries())
  test(`handles sign-in updates (${index + 1})`, () =>
    withTab(async ({ load, down, press, saved }) => {
      const link = new Link(true)
      const shown = { price: 120_000, cost: 3_000_000 }
      load(coin)
      drawTab().stopFreeDraw?.()
      runInThisContext(freeDrawIntentScript)
      rememberTabAccount(account)
      down(link)
      rememberTabAccount(next)
      installFreeDrawIntent(
        drawIntentSettings,
        () => next,
        () => shown,
      )
      await press(link, { pointerId: 2 }, (event) => {
        expect(event.defaultPrevented).toBe(true)
      })
      expect(saved()).toBeNull()

      down(link)
      await press(link)
      expect(saved()).toMatchObject({ account: next, shown })
    }))

test("handles sign-in updates (3)", () =>
  withTab(async ({ load, down, press, saved }) => {
    const link = new Link(true)
    const shown = { price: 120_000, cost: 3_000_000 }
    load(coin, "", shown)
    down(link)
    await press(link, { pointerId: 2 })
    expect(saved()).toMatchObject({ account, shown })
  }))

test("handles sign-in updates (4)", () =>
  withTab(async ({ load, down, press, saved }) => {
    const link = new Link(true)
    const shown = { price: 120_000, cost: 3_000_000 }
    load(coin)
    down(link)
    rememberTabAccount(account)
    installFreeDrawIntent(
      drawIntentSettings,
      () => account,
      () => shown,
    )
    await press(link)
    expect(saved()?.account).toEqual(account)
    expect(saved()?.shown).toBeUndefined()

    await press(link, { detail: 0 })
    expect(saved()?.account).toEqual(account)
    expect(saved()?.shown).toBeUndefined()
  }))

for (const [index, value] of [undefined, "{", '{"user":"buyer","address":42}'].entries())
  test(`handles sign-in updates (${index + 5})`, () =>
    withTab(async ({ load, press, saved }) => {
      const shown = { price: 120_000, cost: 3_000_000 }
      load(coin)
      if (value !== undefined) sessionStorage.setItem(tabAccountKey, value)
      installFreeDrawIntent(
        drawIntentSettings,
        () => undefined,
        () => shown,
      )
      await press(new Link(true), { detail: 0 })
      expect(saved()?.account).toEqual(account)
      expect(saved()?.shown).toBeUndefined()
    }))

for (const [index, input] of [
  "key",
  "other pointer",
  "click",
  "pointer with key",
  "repeat",
  "outside",
].entries())
  for (const [variant, change] of [false, true].entries())
    test(`handles sign-in updates (${8 + index * 2 + variant})`, () =>
      withTab(({ load, down }) => {
        load(origin)
        let current = account
        installFreeDrawIntent(drawIntentSettings, () => current)

        const button = new Button()
        const other = new Button()
        const keydown = (key: string, target = button, repeat = false) => {
          window.dispatchEvent(
            targetEvent(Object.assign(new Event("keydown"), { key, repeat }), target),
          )
        }
        const click = (target: Button, detail: number) =>
          drawTab().drawActivation!(
            targetEvent(Object.assign(new Event("click"), { detail }), target) as MouseEvent,
            current,
          )

        switch (input) {
          case "key":
            keydown(" ")
            keydown("Shift")
            break
          case "other pointer":
            keydown(" ")
            down(other)
            expect(click(other, 1)).toBe("draw")
            break
          case "click":
            keydown(" ")
            expect(click(button, 0)).toBe("draw")
            break
          case "pointer with key":
            down(button)
            keydown("Shift")
            break
          case "repeat":
            keydown(" ", other)
            window.dispatchEvent(targetEvent(new Event("blur"), other))
            keydown(" ", button, true)
            break
          case "outside":
            down(button)
            window.dispatchEvent(targetEvent(new Event("pointerup"), other))
            break
        }
        if (change) current = { ...account, user: "next" }

        const expected = ["repeat", "outside", "click"].includes(input)
          ? "confirm"
          : change
            ? "cancel"
            : "draw"
        expect(click(button, input === "pointer with key" ? 1 : 0)).toBe(expected)
      }))

test("handles sign-in updates (20)", () =>
  withTab(async ({ load, down, press, saved }) => {
    load(origin + "/market")
    const link = new Link(true)
    rememberTabAccount(account)
    down(link)
    await press(link, {}, () => {
      expect(saved()).toBeNull()
      installFreeDrawIntent(drawIntentSettings, () => account)
    })
    expect(saved()).toMatchObject({ account, source: origin + "/market" })
  }))

test("handles sign-in updates (21)", () =>
  withTab(({ load }) => {
    load(origin)
    let current = account
    installFreeDrawIntent(drawIntentSettings, () => current)
    const button = new Button()
    const key = (type: "keydown" | "keyup", key: string) =>
      window.dispatchEvent(targetEvent(Object.assign(new Event(type), { key }), button))
    const click = () =>
      drawTab().drawActivation!(
        targetEvent(Object.assign(new Event("click"), { detail: 0 }), button) as MouseEvent,
        current,
      )
    key("keydown", " ")
    current = { ...account, user: "next" }
    key("keydown", "Enter")
    expect(click()).toBe("draw")
    key("keyup", " ")
    expect(click()).toBe("cancel")
  }))

function inputOrders<T>(steps: T[]): T[][] {
  if (steps.length === 0) return [[]]
  return steps.flatMap((step, index) =>
    inputOrders(steps.filter((_, other) => other !== index)).map((rest) => [step, ...rest]),
  )
}

for (const [index, input] of ["Enter", " ", "pointer"].entries())
  test(`handles sign-in updates (${23 + index})`, () =>
    withTab(({ load, down }) => {
      const accounts = [account, { ...account, user: "next" }, { ...account, address: "next" }]
      for (const next of accounts)
        for (const blur of [undefined, "element", "window"])
          for (const repeat of input === "pointer" ? [false] : [false, true]) {
            const actions = ["release"]
            if (next !== account) actions.push("update")
            if (blur) actions.push("blur")
            if (repeat) actions.push("repeat")
            for (const steps of inputOrders(actions)) {
              load(origin)
              let current = account
              installFreeDrawIntent(drawIntentSettings, () => current)
              const button = new Button()
              const key = (type: string, repeat = false) => {
                const event = Object.assign(new Event(type, { cancelable: true }), {
                  key: input,
                  repeat,
                })
                window.dispatchEvent(targetEvent(event, button))
                return event
              }
              if (input === "pointer") down(button)
              else key("keydown")

              for (const step of steps) {
                if (step === "update") current = next
                if (step === "blur") {
                  const event = new Event("blur")
                  window.dispatchEvent(blur === "window" ? event : targetEvent(event, button))
                }
                if (step === "repeat") {
                  const event = key("keydown", true)
                  if (input === "Enter") expect(event.defaultPrevented).toBe(true)
                }
                if (step === "release") {
                  if (input === "pointer")
                    window.dispatchEvent(targetEvent(new Event("pointerup"), button))
                  else key("keyup")
                }
              }

              const click = targetEvent(
                Object.assign(new Event("click"), { detail: input === "pointer" ? 1 : 0 }),
                button,
              ) as MouseEvent
              const invalid = blur && (input !== "pointer" || blur === "window")
              expect(drawTab().drawActivation!(click, current), steps.join(" → ")).toBe(
                invalid ? "confirm" : next === account ? "draw" : "cancel",
              )
              drawTab().stopFreeDraw?.()
            }
          }
    }))

const pending = { ...account, address: null }
const pendingAddress = { ...account, address: undefined }
const nextUser = { ...account, user: "next" }
const nextAddress = { ...account, address: "next" }
type Buyer = DrawAccount | null | undefined
type ActivationCase = {
  start: { live?: Buyer; tab?: Buyer; shared?: Buyer; shell?: boolean; hint?: "out" }
  release: Buyer
  expected: "draw" | "confirm" | "cancel"
  updates?: Exclude<ObservedDrawAccount, undefined>[]
  shared?: DrawAccount | null
  input?: "Enter" | " " | "other" | "none"
}
const activationCases: ActivationCase[] = [
  ...[{ live: account }, { tab: account }, { tab: account, shell: true }].flatMap(
    (start): ActivationCase[] => [
      { start, release: account, expected: "draw" },
      { start, release: nextUser, expected: "cancel" },
      { start, release: nextAddress, expected: "cancel" },
      { start, release: null, expected: "cancel" },
      { start, release: undefined, expected: "confirm" },
    ],
  ),
  ...[{ live: pending }, { tab: pending }, { tab: pending, shell: true }].flatMap(
    (start): ActivationCase[] => [
      { start, release: pending, expected: "confirm" },
      { start, release: nextUser, expected: "cancel" },
      { start, updates: [account, nextAddress], release: nextAddress, expected: "cancel" },
      { start, updates: [account], release: account, expected: "confirm" },
      { start, release: null, expected: "cancel" },
      { start, release: undefined, expected: "confirm" },
    ],
  ),
  ...[false, true].flatMap((shell): ActivationCase[] => [
    { start: { shared: account, shell }, release: account, expected: "confirm" },
    { start: { shared: account, shell }, release: nextUser, expected: "cancel" },
    { start: { shared: account, shell }, release: nextAddress, expected: "cancel" },
    { start: { shared: account, shell }, release: null, expected: "cancel" },
    { start: { shared: account, shell }, release: undefined, expected: "confirm" },
    { start: { shared: account, shell }, shared: nextUser, release: undefined, expected: "cancel" },
    {
      start: { shared: account, shell },
      shared: null,
      release: account,
      expected: "cancel",
      input: "Enter",
    },
    { start: { tab: pending, shared: account, shell }, release: account, expected: "confirm" },
    {
      start: { tab: pending, shared: account, shell },
      shared: nextAddress,
      release: nextAddress,
      expected: "cancel",
    },
  ]),
  { start: { live: pending, shared: account }, release: nextAddress, expected: "cancel" },
  { start: { live: account, shared: nextUser }, release: account, expected: "draw" },
  {
    start: { live: null, shared: nextUser },
    updates: [account],
    release: account,
    expected: "confirm",
  },
  { start: { live: null }, release: null, expected: "confirm" },
  { start: { live: null }, release: undefined, expected: "confirm" },
  { start: {}, shared: account, release: account, expected: "cancel", input: " " },
  { start: {}, release: null, expected: "confirm" },
  { start: {}, release: undefined, expected: "confirm" },
  {
    start: { shell: true },
    shared: account,
    updates: [account],
    release: account,
    expected: "confirm",
  },
  { start: { shell: true }, release: null, expected: "confirm" },
  { start: { shell: true }, release: undefined, expected: "confirm" },
  {
    start: { shell: true },
    shared: nextAddress,
    updates: [account, nextAddress],
    release: nextAddress,
    expected: "cancel",
  },
  { start: { live: account }, updates: [nextUser, account], release: account, expected: "cancel" },
  { start: { live: account }, updates: [null, account], release: account, expected: "cancel" },
  {
    start: { live: pending },
    updates: [account, nextAddress, account],
    release: account,
    expected: "cancel",
  },
  { start: { shared: account }, shared: null, release: null, expected: "confirm", input: "other" },
  { start: { live: account }, release: nextAddress, expected: "confirm", input: "none" },
  ...[{ live: account }, { tab: account }, { shared: account }].flatMap(
    (start): ActivationCase[] => [
      {
        start,
        updates: [{ user: account.user, address: undefined }],
        release: account,
        expected: "shared" in start ? "confirm" : "draw",
      },
      {
        start,
        updates: [{ user: account.user, address: undefined }],
        release: undefined,
        expected: "confirm",
      },
      {
        start,
        updates: [{ user: nextUser.user, address: undefined }],
        release: account,
        expected: "cancel",
      },
    ],
  ),
  {
    start: { shell: true },
    updates: [pendingAddress, nextUser],
    release: nextUser,
    expected: "cancel",
  },
  {
    start: { shell: true },
    updates: [pendingAddress, account],
    release: account,
    expected: "confirm",
  },
  {
    start: { shell: true },
    updates: [pendingAddress, account, nextAddress],
    release: nextAddress,
    expected: "cancel",
  },
  { start: { shell: true }, updates: [pendingAddress, null], release: null, expected: "cancel" },
  { start: { live: pending, shared: account }, release: pending, expected: "confirm" },
  { start: { live: pending, shared: account }, release: account, expected: "confirm" },
  { start: { live: pending, shared: account }, release: nextUser, expected: "cancel" },
  {
    start: { live: pending, shared: account },
    shared: nextAddress,
    release: pending,
    expected: "cancel",
  },
]
function setPressStart(start: ActivationCase["start"]) {
  if (start.hint) document.documentElement.dataset.sessionHint = start.hint
  if (start.live !== undefined || start.shell)
    installFreeDrawIntent(drawIntentSettings, () => start.live)
  if (start.tab !== undefined) rememberTabAccount(start.tab)
  rememberDrawAccount(start.shared ?? null)
}

for (const [
  index,
  { start, release, expected, updates, shared, input },
] of activationCases.entries())
  test(`handles sign-in updates (${27 + index})`, () =>
    withTab(({ load, down }) => {
      load(origin)
      setPressStart(start)
      const button = new Button()
      if (input === "Enter" || input === " ")
        window.dispatchEvent(
          targetEvent(Object.assign(new Event("keydown"), { key: input, repeat: false }), button),
        )
      else if (input !== "none") down(input === "other" ? new Button() : button)
      for (const update of updates ?? []) {
        rememberTabAccount(update && { user: update.user, address: update.address ?? null })
        document.dispatchEvent(new CustomEvent("luster-draw-account", { detail: update }))
      }
      if (shared !== undefined) rememberDrawAccount(shared)
      const click = targetEvent(
        Object.assign(new Event("click"), { detail: input === "Enter" || input === " " ? 0 : 1 }),
        button,
      ) as MouseEvent
      expect(
        drawTab().drawActivation!(click, release),
        JSON.stringify({ start, updates, shared, release, input }, (_, value) =>
          value === undefined ? "(unknown)" : value,
        ),
      ).toBe(expected)
    }))

test("handles sign-in updates (112)", async () => {
  const starts = new Set([
    ...activationCases.map(({ start }) => JSON.stringify(start)),
    JSON.stringify({ tab: account, shared: nextAddress }),
    JSON.stringify({ tab: account, hint: "out" }),
  ])
  for (const value of starts) {
    const start = JSON.parse(value) as ActivationCase["start"]
    await withTab(async ({ load, down, press, saved }) => {
      load(coin)
      setPressStart(start)
      const link = new Link(true)
      down(link)
      expect((await press(link)).defaultPrevented, JSON.stringify(start)).toBe(false)
      expect(saved(), JSON.stringify(start)).not.toBeNull()
    })
  }
})

for (const [index, { hint, shared, live, update, cancel }] of [
  { cancel: false },
  { live: nextAddress, update: nextAddress, cancel: false },
  { shared: { ...account, address: "third" }, cancel: true },
  { live: account, update: account, cancel: true },
  { live: nextUser, update: nextUser, cancel: true },
  { live: null, update: null, cancel: true },
  { hint: "out", cancel: false },
].entries())
  test(`handles sign-in updates (${113 + index})`, () =>
    withTab(async ({ load, down, press, saved }) => {
      const shown = { price: 120_000, cost: 3_000_000 }
      load(coin)
      rememberTabAccount(account)
      rememberDrawAccount(hint ? null : nextAddress)
      document.documentElement.dataset.sessionHint = hint ?? "in"
      drawTab().linkedDrawAmounts = () => shown
      const link = new Link(true)
      down(link)
      if (shared !== undefined) rememberDrawAccount(shared)
      if (live !== undefined) installFreeDrawIntent(drawIntentSettings, () => live)
      if (update !== undefined)
        document.dispatchEvent(new CustomEvent("luster-draw-account", { detail: update }))
      expect((await press(link)).defaultPrevented).toBe(cancel)
      if (cancel) expect(saved()).toBeNull()
      else {
        expect(saved()).toMatchObject({ account: hint ? null : nextAddress })
        expect(saved()?.shown).toBeUndefined()
        expect(saved()?.noticeOnly).toBeUndefined()
      }
    }))

test("handles sign-in updates (26)", () =>
  withTab(async ({ load, press, saved }) => {
    const shown = { price: 120_000, cost: 3_000_000 }
    for (const source of [origin + "/profile", origin + "/market", coin]) {
      load(source, "", shown)
      const link = new Link(true)
      const enter = (repeat: boolean) => {
        const event = Object.assign(new Event("keydown", { cancelable: true }), {
          key: "Enter",
          repeat,
        })
        window.dispatchEvent(targetEvent(event, link))
        return event
      }
      expect(enter(false).defaultPrevented).toBe(false)
      await press(link, { detail: 0 })
      expect(saved()?.shown).toEqual(shown)
      expect(enter(true).defaultPrevented).toBe(true)
      await press(link, { detail: 0 })
      expect(saved()?.shown).toBeUndefined()
    }
  }))

test("Gacha draws only when the last link pressed in the tab was a draw link", () =>
  withTab(async ({ load, press }) => {
    load(coin)
    await press(new Link(true))
    load(origin + "/", coin)
    const arrived = takeLinkedDraw()
    expect(arrived).toMatchObject({ source: coin, account })
    // No amounts were read this early, so the wallet's confirmation is shown.
    expect(arrived?.shown).toBeUndefined()

    load(coin)
    await press(new Link(true))
    load(coin)
    await press(new Link(false))
    load(origin + "/", coin)
    expect(takeLinkedDraw()).toBeUndefined()
  }))

const another = { user: "another buyer", address: "another wallet" }
for (const [number, { tabAccount, reload = false, expected }] of [
  { expected: account },
  { tabAccount: { ...account, address: "another wallet" }, reload: true, expected: account },
  { tabAccount: another, expected: another },
  { tabAccount: another, reload: true, expected: another },
  { tabAccount: null, expected: null },
  { tabAccount: null, reload: true, expected: account },
].entries())
  test(`the account of the sign-in session (${number + 1})`, () =>
    withTab(async ({ load, press, saved }) => {
      load(coin)
      if (tabAccount !== undefined) rememberTabAccount(tabAccount)
      if (reload) load(coin)
      await press(new Link(true))
      expect(saved()?.account).toEqual(expected)
      expect(saved()?.tabAccount).toEqual(reload ? (tabAccount ?? undefined) : tabAccount)
      expect(saved()?.noticeOnly).toBeUndefined()
    }))

test("a press reaches only the page its link opens", async () => {
  await mock.module("cloudflare:workers", () => ({ env: {} }))
  await mock.module("next/headers", () => ({ headers: async () => new Headers() }))
  const mode = process.env.MODE
  // The design fixtures read no exchange rates.
  process.env.MODE = "design-review"
  let page: string
  try {
    const { default: Layout } = await import("../src/app/layout")
    page = renderToStaticMarkup(await Layout({ children: null }))
  } finally {
    if (mode === undefined) delete process.env.MODE
    else process.env.MODE = mode
  }
  const head = /<script>([\s\S]*?)<\/script>/.exec(page)![1]!
  await withTab(async ({ load, press, saved }) => {
    load(coin)
    await press(new Link(true))
    load(origin + "/", coin)
    runInThisContext(head)
    expect(takeLinkedDraw()).toMatchObject({ source: coin, account })

    load(coin)
    await press(new Link(true))
    load(coin)
    runInThisContext(head)
    expect(saved()).toBeNull()
  })
})

test("a press that React stops while it hydrates the link still draws on Gacha", () =>
  withTab(async ({ load, press }) => {
    load(coin)
    await press(new Link(true), {}, () => "stop")
    await Bun.sleep(1)
    load(origin + "/", coin)
    expect(takeLinkedDraw()).toMatchObject({ source: coin, account })
  }))

for (const [name, click, target] of [
  ["with the Command key", { metaKey: true }],
  ["with the Control key", { ctrlKey: true }],
  ["with the Shift key", { shiftKey: true }],
  ["with the Option key", { altKey: true }],
  ["of the middle button", { button: 1 }],
  ["on a link to a new tab", {}, "_blank"],
] as const)
  test(`a press ${name} records no draw`, () =>
    withTab(async ({ load, press, saved }) => {
      load(coin)
      await press(new Link(true, target), click)
      expect(saved()).toBeNull()
    }))

for (const stops of [false, true])
  test(`a press that the page takes back${stops ? " and stops" : ""} records no draw`, () =>
    withTab(async ({ load, press, route, saved }) => {
      load(coin)
      await press(new Link(true), {}, (event) => {
        event.preventDefault()
        if (stops) return "stop"
      })
      await Bun.sleep(1)
      expect(saved()).toBeNull()
      route(origin + "/")
      expect(takeLinkedDraw()).toBeUndefined()
    }))

test("a press that the router takes stays one draw", () =>
  withTab(async ({ load, press, route }) => {
    load(coin)
    let pressed: string | undefined
    await press(new Link(true), {}, (event) => {
      pressed = drawTab().linkedDraw?.id
      event.preventDefault()
      routeLinkedDraw(event, origin + "/")
    })
    await Bun.sleep(1)
    route(origin + "/")
    expect(pressed).toBeString()
    expect(takeLinkedDraw()).toMatchObject({ id: pressed, route: "client" })
    expect(takeLinkedDraw()).toBeUndefined()
  }))

/** The wallet shell mounts while React handles the click, which has passed window by then. */
const installs: Listen = () => void installFreeDrawIntent(drawIntentSettings)

for (const [reaches, mounted, listen] of [
  ["window and document", true, undefined],
  ["only window", true, () => "stop"],
  ["only document", false, installs],
] as [string, boolean, Listen | undefined][])
  test(`a press that reaches the listener at ${reaches} is recorded once`, () =>
    withTab(async ({ load, press, route, saved }) => {
      load(coin)
      if (!mounted) drawTab().stopFreeDraw?.()
      let records = 0
      document.addEventListener("luster-draw-intent", () => records++)
      await press(new Link(true), {}, listen)
      await Bun.sleep(1)
      expect(records).toBe(1)
      expect(saved()).toMatchObject({ source: coin, target: origin + "/" })
      route(origin + "/")
      expect(takeLinkedDraw()).toMatchObject({ source: coin, account })
      expect(takeLinkedDraw()).toBeUndefined()
    }))

test("a press taken back before the listener is installed records no draw", () =>
  withTab(async ({ load, press, saved }) => {
    load(coin)
    drawTab().stopFreeDraw?.()
    await press(new Link(true), {}, (event) => {
      event.preventDefault()
      return installs(event)
    })
    expect(saved()).toBeNull()
  }))

test("a press after the listener is removed records no draw", () =>
  withTab(async ({ load, press, saved }) => {
    load(coin)
    drawTab().stopFreeDraw?.()
    await press(new Link(true))
    expect(saved()).toBeNull()
  }))

test("another link pressed in the same document ends the press before it", () =>
  withTab(async ({ load, press, saved }) => {
    load(coin)
    await press(new Link(true), {}, () => "stop")
    expect(saved()).not.toBeNull()
    await press(new Link(false), {}, () => "stop")
    expect(saved()).toBeNull()
  }))

test("restoring an earlier page ends the draw press that was waiting there", () =>
  withTab(async ({ load, route, press }) => {
    load(coin)
    await press(new Link(true))
    window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }))
    route(origin + "/")
    expect(takeLinkedDraw()).toBeUndefined()
  }))

test("a press keeps the amounts it showed only while its document stays", () =>
  withTab(async ({ load, route, down, press, saved }) => {
    const shown = { price: 120_000, cost: 3_000_000 }
    const link = new Link(true)
    load(coin, "", shown)
    down(link)
    await press(link)
    route(origin + "/")
    expect(takeLinkedDraw()?.shown).toEqual(shown)

    load(coin, "", shown)
    down(link)
    await press(link)
    expect(saved()?.shown).toEqual(shown)
    load(origin + "/", coin)
    const arrived = takeLinkedDraw()
    expect(arrived).toMatchObject({ source: coin, account })
    expect(arrived?.shown).toBeUndefined()
  }))

/** A verbatim copy of the claim in the version before this one, which a tab or a rollback can still run. */
async function claimInPreviousVersion(intent: LinkedDraw) {
  const usedIntentsKey = "luster-used-draw-intents"
  try {
    return await navigator.locks.request(usedIntentsKey, () => {
      const now = Date.now()
      if (!pressIsCurrent(intent, now)) return false
      const used = JSON.parse(localStorage.getItem(usedIntentsKey) ?? "[]") as [string, number][]
      const live = used.filter(([, until]) => until > now)
      if (live.some(([id]) => id === intent.id)) return false
      live.push([intent.id, drawDeadline(intent)])
      localStorage.setItem(usedIntentsKey, JSON.stringify(live))
      return true
    })
  } catch {
    return false
  }
}

const usedKey = "luster-used-draw-intents"
const checkedKey = "luster-draw-intents-checked-at"
const start = 1_800_000_000_000
const linkedPress = (id: string, at = start): LinkedDraw => ({
  id,
  source: "https://luster.test/market",
  target: "https://luster.test/",
  route: "document",
  account,
  at,
})

/** Tabs that share one storage, one device clock and one set of locks. */
async function withSharedTabs(
  run: (shared: {
    storage: ReturnType<typeof memoryStorage>
    lockNames: Set<string>
    setClock: (now: number) => void
    useStorage: (storage: Pick<Storage, "getItem" | "setItem">) => void
  }) => Promise<void>,
) {
  const descriptors = {
    locks: Object.getOwnPropertyDescriptor(navigator, "locks"),
    storage: Object.getOwnPropertyDescriptor(globalThis, "localStorage"),
  }
  let now = start
  const clock = spyOn(Date, "now").mockImplementation(() => now)
  const locks = tabLocks()
  const lockNames = new Set<string>()
  const useStorage = (value: Pick<Storage, "getItem" | "setItem">) =>
    void Object.defineProperty(globalThis, "localStorage", { configurable: true, value })
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request(name: string, claim: () => boolean) {
        lockNames.add(name)
        return locks.request(name, {}, claim)
      },
    },
  })
  const storage = memoryStorage()
  try {
    useStorage(storage)
    await run({ storage, lockNames, setClock: (value) => void (now = value), useStorage })
  } finally {
    clock.mockRestore()
    if (descriptors.locks) Object.defineProperty(navigator, "locks", descriptors.locks)
    else Reflect.deleteProperty(navigator, "locks")
    if (descriptors.storage) Object.defineProperty(globalThis, "localStorage", descriptors.storage)
    else Reflect.deleteProperty(globalThis, "localStorage")
  }
}

test("one pending press can be claimed across tabs and needs shared storage", () =>
  withSharedTabs(async ({ setClock, useStorage }) => {
    const intent = linkedPress("one-press")
    const claimed = await Promise.all([claimLinkedDraw(intent), claimLinkedDraw({ ...intent })])
    expect(claimed.filter(Boolean)).toHaveLength(1)
    expect(await claimLinkedDraw(linkedPress("next-press"))).toBe(true)
    setClock(start + 30_001)
    expect(await claimLinkedDraw(linkedPress("later-press", start + 30_001))).toBe(true)
    setClock(start + 1)
    expect(await claimLinkedDraw({ ...intent })).toBe(false)
    setClock(start + 30_002)
    expect(await claimLinkedDraw(linkedPress("new-press", start + 30_002))).toBe(true)
    useStorage(memoryStorage(true))
    expect(await claimLinkedDraw(linkedPress("unsaved-press", start + 30_002))).toBe(false)
    expect(await claimLinkedDraw(linkedPress("expired-press", start + 1))).toBe(false)
  }))

for (const [order, first, second] of [
  ["this version, then the previous one", claimLinkedDraw, claimInPreviousVersion],
  ["the previous version, then this one", claimInPreviousVersion, claimLinkedDraw],
] as const)
  test(`each press continues once in ${order}`, () =>
    withSharedTabs(async ({ lockNames }) => {
      const press = linkedPress("shared-press")
      const claimed = await Promise.all([first(press), second({ ...press })])
      expect(claimed).toEqual([true, false])
      expect(await second(linkedPress("next-press"))).toBe(true)
      expect(await first(linkedPress("next-press"))).toBe(false)
      expect(await first(linkedPress("last-press"))).toBe(true)
      expect([...lockNames]).toEqual([usedKey])
    }))

for (const checkedAt of [null, "", "not a time", "Infinity", "{}"])
  test(`a press continues once when the last checked time is ${JSON.stringify(checkedAt)}`, () =>
    withSharedTabs(async ({ storage }) => {
      if (checkedAt !== null) storage.setItem(checkedKey, checkedAt)
      expect(await claimLinkedDraw(linkedPress("press"))).toBe(true)
      expect(await claimLinkedDraw(linkedPress("press"))).toBe(false)
      expect(storage.getItem(checkedKey)).toBe(String(start))
    }))

for (const key of [usedKey, checkedKey])
  test(`a press is not used when ${key} cannot be written`, () =>
    withSharedTabs(async ({ storage, useStorage }) => {
      useStorage({
        getItem: storage.getItem,
        setItem(name, value) {
          if (name === key) throw new Error("full")
          storage.setItem(name, value)
        },
      })
      expect(await claimLinkedDraw(linkedPress("press"))).toBe(false)
      expect(storage.getItem(usedKey)).toBeNull()
    }))

for (const saved of ["{", "null", '{"intents":[]}', "[null]", '[["used"]]'])
  test(`presses continue again after one meets the unreadable record ${saved}`, () =>
    withSharedTabs(async ({ storage }) => {
      storage.setItem(usedKey, saved)
      const press = linkedPress("press")
      // Whether this press was used cannot be known, so it ends here in every tab and version.
      expect(await claimLinkedDraw(press)).toBe(false)
      expect(await claimLinkedDraw({ ...press })).toBe(false)
      expect(await claimInPreviousVersion({ ...press })).toBe(false)
      expect(await claimLinkedDraw(linkedPress("next-press"))).toBe(true)
      expect(await claimInPreviousVersion(linkedPress("last-press"))).toBe(true)
    }))

describe("the page that takes a linked press", () => {
  const origin = "https://luster.test"
  const click = {} as MouseEvent
  const names = ["document", "sessionStorage", "location"] as const
  let before: (PropertyDescriptor | undefined)[]
  let storage: ReturnType<typeof memoryStorage>
  let tab: { linkedDraw?: LinkedDraw; routedDrawClick?: MouseEvent; referrer: string }
  let loadedBy: string
  let href: string

  beforeEach(() => {
    before = [
      ...names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name)),
      Object.getOwnPropertyDescriptor(performance, "getEntriesByType"),
    ]
    storage = memoryStorage()
    tab = { referrer: "" }
    loadedBy = "navigate"
    href = origin + "/"
    const values = {
      document: tab,
      sessionStorage: { ...storage, removeItem: (key: string) => void storage.values.delete(key) },
      location: {
        origin,
        get href() {
          return href
        },
      },
    }
    for (const name of names)
      Object.defineProperty(globalThis, name, { configurable: true, value: values[name] })
    Object.defineProperty(performance, "getEntriesByType", {
      configurable: true,
      value: () => [{ type: loadedBy }],
    })
  })
  afterEach(() => {
    for (const [i, name] of [...names, "getEntriesByType"].entries()) {
      const owner = name === "getEntriesByType" ? performance : globalThis
      if (before[i]) Object.defineProperty(owner, name, before[i])
      else Reflect.deleteProperty(owner, name)
    }
  })

  /** What the click listener stores for a press on a Draw now link. */
  function press(target: string, change: Partial<LinkedDraw> = {}) {
    const intent: LinkedDraw = {
      id: "one-press",
      at: Date.now(),
      account,
      source: href,
      target,
      route: "document",
      ...change,
    }
    storage.setItem(drawIntentKey, JSON.stringify(intent))
    tab.linkedDraw = intent
    return intent
  }

  test("Gacha takes a press on the Profile over it once, whatever its address", () => {
    for (const address of ["/", "/#m-action", "/?lang=en#m-action", "/?coin=12"]) {
      href = origin + address
      const link = origin + "/?lang=en"
      const taken = { source: origin + "/profile", target: href }
      press(link)
      routeLinkedDraw(click, link, taken)
      expect(takeLinkedDraw()).toMatchObject({ ...taken, id: "one-press", account })
      expect(takeLinkedDraw()).toBeUndefined()
      expect(storage.values.size).toBe(0)
    }
  })

  test("Gacha refuses a press that was not handed over to it", () => {
    for (const address of ["/", "/#m-action"]) {
      href = origin + address
      const intent = press(origin + "/#m-action")
      // The router reports another link than the pressed one.
      routeLinkedDraw(click, origin + "/", { source: origin + "/profile", target: href })
      expect(tab.linkedDraw).toEqual(intent)
      expect(takeLinkedDraw()).toBeUndefined()
      expect(storage.values.size).toBe(0)
    }
  })

  test("a press handed over in one document is no use in the next", () => {
    const target = origin + "/"
    press(target)
    routeLinkedDraw(click, target, { source: origin + "/profile", target })
    delete tab.linkedDraw
    tab.referrer = origin + "/profile"
    expect(takeLinkedDraw()).toBeUndefined()
    expect(storage.values.size).toBe(0)
  })

  test("a press that loads Gacha needs its page, query, referrer, plain load and 30 seconds", () => {
    const profile = origin + "/profile?lang=en"
    const arrive = (
      address: string,
      {
        referrer = profile,
        type = "navigate",
        ...change
      }: Partial<LinkedDraw> & {
        referrer?: string
        type?: string
      } = {},
    ) => {
      href = profile
      press(origin + "/?lang=en", change)
      delete tab.linkedDraw
      href = origin + address
      tab.referrer = referrer
      loadedBy = type
      return takeLinkedDraw()
    }
    expect(arrive("/?lang=en")?.source).toBe(profile)
    for (const address of ["/", "/?lang=ja", "/?lang=en#m-action", "/market?lang=en"])
      expect(arrive(address)).toBeUndefined()
    for (const referrer of [origin + "/market", ""])
      expect(arrive("/?lang=en", { referrer })).toBeUndefined()
    for (const type of ["reload", "back_forward"])
      expect(arrive("/?lang=en", { type })).toBeUndefined()
    expect(arrive("/?lang=en", { at: Date.now() + 5_000 })).toBeUndefined()
    // Gacha takes an old press only to tell the buyer.
    expect(pressIsCurrent(arrive("/?lang=en", { at: Date.now() - 30_000 })!)).toBe(false)
    const elsewhere = "https://elsewhere.test/profile"
    expect(arrive("/?lang=en", { source: elsewhere, referrer: elsewhere })).toBeUndefined()
  })
})
