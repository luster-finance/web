import { describe, expect, test } from "bun:test"

import { isolatedOrigin, payload, validId } from "../src/analytics/events"

describe("GA4 wire contract", () => {
  test("accepts only a web measurement ID", () => {
    for (const value of [
      "",
      "G-",
      "UA-123",
      "g-ABCDEFGHIJ",
      "G-ABC?utm_source=mine",
      "G-ABCDEFGHIJ\n",
    ])
      expect(validId(value)).toBe(false)
    expect(validId("G-ABCDEFGHIJ")).toBe(true)
  })
  test("rebuilds allowed fields, rejecting impossible phase or mode combinations", () => {
    expect(
      payload("operation_complete", {
        operation: "list",
        transaction_mode: "demo",
        signature: "private",
      }),
    ).toEqual({ operation: "list", transaction_mode: "demo" })
    expect(
      payload("operation_complete", { operation: "cancel", transaction_mode: "on_chain" }),
    ).toBeNull()
    expect(
      payload("operation_cancel", { operation: "delist", transaction_mode: "on_chain" }),
    ).toEqual({ operation: "delist", transaction_mode: "on_chain" })
    expect(payload("operation_start", { operation: "accept", transaction_mode: "demo" })).toBeNull()
    expect(payload("page_view", { screen_name: "/?email=private" })).toBeNull()
    expect(payload("login", { email: "private" })).toEqual({})
    expect(payload("toString", {})).toBeNull()
  })
})

import { bindConsent, emit, onceDuringConsent, receipt, view } from "../src/analytics/browser"

test("consent, SPA commits and receipt recovery never replay completed UI work", async () => {
  let granted = false
  let update: (() => void) | undefined
  const source = {
    granted: () => granted,
    subscribe: (callback: () => void) => {
      update = callback
      return () => {}
    },
  }
  const hits: string[] = []
  let opens = 0,
    closes = 0
  const open = () => {
    opens++
    return {
      send: (hit: { name: string }) => hits.push(hit.name),
      close: () => {
        closes++
      },
    }
  }
  const store = new Map<string, string>()
  let tasks = Promise.resolve()
  const locks = {
    request: (_key: string, work: () => Promise<void>) => {
      tasks = tasks.then(work)
      return tasks
    },
  }
  const descriptors = Object.getOwnPropertyDescriptors(globalThis)
  const mocks = {
    document: { querySelector: () => null },
    navigator: { locks },
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, v: string) => store.set(key, v),
      removeItem: (key: string) => store.delete(key),
    },
  }
  for (const [key, value] of Object.entries(mocks))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  try {
    bindConsent("", source, open)
    bindConsent("not-a-stream", source, open)
    bindConsent("G-ABCDEFGHIJ", null, open)
    const off = bindConsent("G-ABCDEFGHIJ", source, open)
    view("market")
    emit("login_start", {})
    expect(opens).toBe(0)
    granted = true
    update?.()
    view("market")
    view("market")
    view("profile")
    view("market")
    receipt("remember", "draw", "private-request")
    await tasks
    expect(JSON.stringify([...store])).not.toContain("private-request")
    off?.()
    const restored = bindConsent("G-ABCDEFGHIJ", source, open)
    view("market")
    receipt("confirm", "draw", "private-request")
    receipt("confirm", "draw", "private-request")
    receipt("confirm", "cancel", "unknown")
    receipt("remember", "delist", "local-signature")
    receipt("confirm", "delist", "local-signature")
    await tasks
    expect(hits).toEqual([
      "page_view",
      "page_view",
      "page_view",
      "page_view",
      "operation_complete",
      "operation_cancel",
    ])
    const login = onceDuringConsent(() => emit("login", {}))
    granted = false
    update?.()
    emit("login", {})
    granted = true
    update?.()
    login()
    expect(hits).toHaveLength(6)
    expect(closes).toBe(2)
    restored?.()
  } finally {
    for (const key of Object.keys(mocks)) {
      const descriptor = descriptors[key as keyof typeof globalThis]
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

test("the isolated tag origin must be an exact HTTPS origin outside the application cookie site", () => {
  expect(isolatedOrigin("https://tag.example")).toBe("https://tag.example")
  for (const value of [
    undefined,
    "",
    "http://tag.example",
    "https://tag.example/?id=x",
    "https://testnet.luster.finance",
    "https://luster.finance",
    "https://sub.luster.finance.",
    "https://user@tag.example",
  ])
    expect(isolatedOrigin(value)).toBeNull()
})
