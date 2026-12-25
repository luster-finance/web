import { describe, expect, test } from "bun:test"

import { isolatedOrigin, measurement, payload, validId } from "../src/analytics/events"

const { vars } = Bun.JSONC.parse(
  await Bun.file(new URL("../wrangler.jsonc", import.meta.url)).text(),
) as { vars: Record<string, string> }

describe("the deployed GA4 settings", () => {
  test("turn on measurement on the production host", () => {
    expect(measurement("testnet.luster.finance", vars)).toEqual({
      id: vars.GA4_MEASUREMENT_ID,
      frame: vars.GA4_FRAME_ORIGIN,
    })
  })
  test.each([
    "127.0.0.1:5179",
    "localhost:5179",
    "2a864f48-luster-web-pr-preview.yamadaasuma.workers.dev",
    "testnet.luster.finance.example.invalid",
    null,
  ])("stay unused on %s", (host) => {
    expect(measurement(host, vars)).toEqual({ id: "", frame: "" })
  })
})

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

import {
  bindAnalytics,
  countLoginAfterReload,
  emit,
  onceThisSession,
  receipt,
  view,
} from "../src/analytics/browser"

test("every page view opens the tag, and receipt recovery never replays completed UI work", async () => {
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
    bindAnalytics("", open)
    bindAnalytics("not-a-stream", open)
    expect(opens).toBe(0)
    const off = bindAnalytics("G-ABCDEFGHIJ", open)
    expect(opens).toBe(1)
    emit("login_start", {})
    view("market")
    view("market")
    view("profile")
    view("market")
    receipt("remember", "draw", "private-request")
    await tasks
    expect(JSON.stringify([...store])).not.toContain("private-request")
    const login = onceThisSession(() => emit("login", {}))
    off?.()
    // A callback from a closed tag session never sends, even after the next page opens the tag again.
    const restored = bindAnalytics("G-ABCDEFGHIJ", open)
    view("market")
    login()
    receipt("confirm", "draw", "private-request")
    receipt("confirm", "draw", "private-request")
    receipt("confirm", "cancel", "unknown")
    receipt("remember", "delist", "local-signature")
    receipt("confirm", "delist", "local-signature")
    await tasks
    const again = onceThisSession(() => emit("login", {}))
    again()
    again()
    expect(hits).toEqual([
      "page_view",
      "page_view",
      "page_view",
      "page_view",
      "operation_complete",
      "operation_cancel",
      "login",
    ])
    restored?.()
    expect(closes).toBe(2)
  } finally {
    for (const key of Object.keys(mocks)) {
      const descriptor = descriptors[key as keyof typeof globalThis]
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

test("a login that reloads the page is sent once, by the next page", () => {
  const hits: string[] = []
  const open = () => ({ send: (hit: { name: string }) => hits.push(hit.name), close() {} })
  const store = new Map<string, string>()
  const mocks = {
    document: { querySelector: () => null },
    sessionStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    },
  }
  const descriptors = Object.getOwnPropertyDescriptors(globalThis)
  for (const [key, value] of Object.entries(mocks))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  try {
    // A site without the tag remembers nothing.
    countLoginAfterReload()
    expect(store.size).toBe(0)
    const off = bindAnalytics("G-ABCDEFGHIJ", open)
    view("market")
    countLoginAfterReload()
    expect(hits).toEqual(["page_view"])
    off?.()
    const next = bindAnalytics("G-ABCDEFGHIJ", open)
    view("market")
    view("profile")
    expect(hits).toEqual(["page_view", "page_view", "login", "page_view"])
    next?.()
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
