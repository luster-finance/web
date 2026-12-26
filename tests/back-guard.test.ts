import { beforeEach, expect, test } from "bun:test"

import { backGuard } from "../src/edition/pack-opening/back-guard"

type Entry = { path: string; state: Record<string, unknown> | null }
let entries: Entry[]
let at: number
let answers: boolean
let page: AbortController

const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
const here = () => entries[at]!
const onPack = () => here().state?.lusterPack === true

function go(by: number) {
  setTimeout(() => {
    if (!answers || !entries[at + by]) return
    at += by
    window.dispatchEvent(Object.assign(new Event("popstate"), { state: here().state }))
  })
}
/** What the browser's own button does here. A script's step does the same. */
const press = async (by: number) => {
  go(by)
  await settle()
}

/** Loads the page at the entry the tab is on. */
function load() {
  page?.abort()
  page = new AbortController()
  Object.assign(globalThis, { window: new EventTarget() })
  Object.assign(window, {
    navigation: {
      get canGoForward() {
        return at < entries.length - 1
      },
    },
  })
  return backGuard(page.signal)
}

beforeEach(() => {
  entries = [
    { path: "/market", state: null },
    { path: "/", state: {} },
  ]
  at = 1
  answers = true
  Object.assign(globalThis, {
    scrollY: 0,
    location: {
      get pathname() {
        return here().path
      },
    },
    history: {
      get state() {
        return here().state
      },
      replaceState: (state: Entry["state"]) => (here().state = state),
      pushState(state: Entry["state"]) {
        entries = [...entries.slice(0, at + 1), { path: here().path, state }]
        at++
      },
      back: () => go(-1),
      forward: () => go(1),
    },
  })
})

// If this breaks, a buyer whose page came back from the browser's cache loses every later pack to one Back.
test("a step back that never ended does not stop the next purchase", async () => {
  const back = load()
  back.expect()
  back.hold()
  answers = false
  back.release()
  await settle()
  answers = true
  window.dispatchEvent(new Event("pagehide"))
  window.dispatchEvent(new Event("pageshow"))
  await settle()
  expect([at, onPack()]).toEqual([1, false])
  back.expect()
  back.hold()
  await press(-1)
  expect(here().path).toBe("/")
  back.release()
  await press(-1)
  expect(here().path).toBe("/market")
})

// If this breaks, a pack that ends as the page goes away moves the buyer to a page they did not ask for.
test("a page that is going away keeps the entry, and takes it away when it returns", async () => {
  const back = load()
  back.expect()
  back.hold()
  window.dispatchEvent(new Event("pagehide"))
  back.release()
  await settle()
  expect([at, onPack()]).toEqual([2, true])
  window.dispatchEvent(new Event("pageshow"))
  await settle()
  expect([at, onPack()]).toEqual([1, false])
})

// If this breaks, a buyer who reloads with a pack open has to press Back twice to leave Gacha.
test("a reload on the pack's entry steps back to the page's own", async () => {
  load().expect()
  expect([at, onPack()]).toEqual([2, true])
  load()
  await settle()
  expect([at, onPack()]).toEqual([1, false])
})

// If this breaks, Forward no longer reaches the page a buyer opened while a purchase was starting.
test("Forward passes the entry of an ended purchase, and steps back when nothing lies beyond", async () => {
  const back = load()
  back.expect()
  back.release(false)
  entries.push({ path: "/profile", state: {} })
  at = 1
  load()
  await press(1)
  expect(here().path).toBe("/profile")

  entries.pop()
  at = 1
  load()
  await press(1)
  expect([at, onPack()]).toEqual([1, false])
})
