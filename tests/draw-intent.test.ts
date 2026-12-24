import { expect, spyOn, test } from "bun:test"

import {
  accountAtDrawPress,
  bindFirstDrawWallet,
  claimLinkedDraw,
  discardLinkedDraw,
  drawAccountKey,
  drawIntentKey,
  pressIsCurrent,
  rememberDrawAccount,
  sameDrawAccount,
  type DrawPress,
  type LinkedDraw,
} from "../src/edition/draw-intent"
import { memoryStorage } from "./purchase-fixture"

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

test("one pending press can be claimed across tabs and needs shared storage", async () => {
  const descriptors = {
    locks: Object.getOwnPropertyDescriptor(navigator, "locks"),
    storage: Object.getOwnPropertyDescriptor(globalThis, "localStorage"),
  }
  const intent: LinkedDraw = {
    id: "one-press",
    source: "https://luster.test/market",
    target: "https://luster.test/",
    route: "document",
    account,
    at: Date.now(),
  }
  let now = intent.at
  const clock = spyOn(Date, "now").mockImplementation(() => now)
  let held: Promise<unknown> = Promise.resolve()
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request<T>(_key: string, run: () => T) {
        const next = held.then(run)
        held = next.catch(() => {})
        return next
      },
    },
  })
  try {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: memoryStorage(),
    })
    const claimed = await Promise.all([claimLinkedDraw(intent), claimLinkedDraw({ ...intent })])
    expect(claimed.filter(Boolean)).toHaveLength(1)
    expect(await claimLinkedDraw({ ...intent, id: "next-press" })).toBe(true)
    now = intent.at + 30_001
    expect(await claimLinkedDraw({ ...intent, id: "later-press", at: now })).toBe(true)
    now = intent.at + 1
    expect(await claimLinkedDraw({ ...intent })).toBe(false)
    now = intent.at + 30_002
    expect(await claimLinkedDraw({ ...intent, id: "new-press", at: now })).toBe(true)
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: memoryStorage(true),
    })
    expect(await claimLinkedDraw(intent)).toBe(false)
    expect(await claimLinkedDraw({ ...intent, at: Date.now() - 30_001 })).toBe(false)
  } finally {
    clock.mockRestore()
    if (descriptors.locks) Object.defineProperty(navigator, "locks", descriptors.locks)
    else Reflect.deleteProperty(navigator, "locks")
    if (descriptors.storage) Object.defineProperty(globalThis, "localStorage", descriptors.storage)
    else Reflect.deleteProperty(globalThis, "localStorage")
  }
})
