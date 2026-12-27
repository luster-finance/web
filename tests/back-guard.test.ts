import { afterEach, beforeEach, expect, test } from "bun:test"

import { backGuard } from "../src/edition/pack-opening/back-guard"

type Entry = { url: string; state: Record<string, unknown> | null }
let entries: Entry[]
let at: number
let page: AbortController
let steps: number
const browserGlobals = [
  "window",
  "document",
  "scrollX",
  "scrollY",
  "sessionStorage",
  "location",
  "history",
] as const
let originals: (PropertyDescriptor | undefined)[]

const here = () => entries[at]!
const settle = () => new Promise<void>((resolve) => setTimeout(resolve))

function traverse(by: number) {
  at += by
  window.dispatchEvent(new Event("popstate"))
}

function load(lastPress = Date.now()) {
  page?.abort()
  page = new AbortController()
  return backGuard(page.signal, lastPress)
}

beforeEach(() => {
  originals = browserGlobals.map((name) => Object.getOwnPropertyDescriptor(globalThis, name))
  entries = [
    { url: "/market", state: null },
    { url: "/?lang=en#content", state: {} },
  ]
  at = 1
  steps = 0
  const tab = new Map<string, string>()
  Object.assign(globalThis, {
    window: new EventTarget(),
    document: new EventTarget(),
    scrollX: 0,
    scrollY: 380,
    sessionStorage: {
      getItem: (key: string) => tab.get(key) ?? null,
      setItem: (key: string, value: string) => tab.set(key, value),
    },
    location: {
      get href() {
        return here().url
      },
    },
    history: {
      scrollRestoration: "auto",
      get state() {
        return here().state
      },
      replaceState(state: Entry["state"]) {
        here().state = state
      },
      pushState(state: Entry["state"]) {
        entries = [...entries.slice(0, at + 1), { url: here().url, state }]
        at++
      },
      back() {
        steps++
        setTimeout(() => traverse(-1))
      },
    },
  })
})

afterEach(async () => {
  try {
    page?.abort()
    // Let pending history and scroll-restoration callbacks finish with the same fake page.
    await settle()
  } finally {
    browserGlobals.forEach((name, index) => {
      const original = originals[index]
      if (original) Object.defineProperty(globalThis, name, original)
      else Reflect.deleteProperty(globalThis, name)
    })
  }
})

test("only the Back between the matched entries keeps the pack", () => {
  const back = load()
  back.hold()
  traverse(-1)
  expect(back.moved()).toBe(true)
  traverse(-1)
  expect([here().url, back.moved(), steps]).toEqual(["/market", false, 0])
})

test("after closing a pack, another Back leaves without visiting the pack entry", async () => {
  const back = load()
  back.hold()
  back.release()
  await settle()
  expect([here().url, back.moved(), steps]).toEqual(["/?lang=en#content", true, 1])
  traverse(-1)
  expect(here().url).toBe("/market")
})

test("closing the pack while the browser is leaving does not replace that navigation", async () => {
  const back = load()
  back.hold()
  window.dispatchEvent(new Event("pagehide"))
  back.release()
  await settle()
  expect(steps).toBe(0)
})

test("a reopened pack can use the same entry after a reload", async () => {
  const back = load()
  back.hold()
  const restored = load(-Infinity)
  restored.hold()
  restored.release()
  await settle()
  expect([at, steps]).toEqual([1, 1])
  traverse(-1)
  expect(here().url).toBe("/market")
})

for (const backFirst of [false, true])
  test(`a closed pack leaves no extra Back when Forward beats the reload (${backFirst ? "already on the page entry" : "on the pack entry"})`, async () => {
    const back = load()
    back.hold()
    if (backFirst) traverse(-1)
    back.release()
    await settle()
    expect(at).toBe(1)
    page.abort()
    traverse(1)
    load()
    await settle()
    expect(at).toBe(1)
    traverse(-1)
    expect(here().url).toBe("/market")
  })

test("after a long wait, the matching Back still protects the pack", () => {
  const back = load(Date.now() - 10_500)
  back.hold()
  traverse(-1)
  expect([here().url, back.moved()]).toEqual(["/?lang=en#content", true])
  traverse(-1)
  expect([here().url, back.moved(), steps]).toEqual(["/market", false, 0])
})
