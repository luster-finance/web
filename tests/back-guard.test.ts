import { beforeEach, expect, test } from "bun:test"

import { backGuard } from "../src/edition/pack-opening/back-guard"

type Entry = { path: string; state: Record<string, unknown> | null }
let entries: Entry[]
let at: number
let answers: boolean
let page: AbortController
/** Steps that the page's own script has taken. */
let steps: number

const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
const here = () => entries[at]!
const onPack = () => !!here().state?.lusterPack

function go(by: number) {
  setTimeout(() => {
    if (!answers || !entries[at + by]) return
    at += by
    window.dispatchEvent(Object.assign(new Event("popstate"), { state: here().state }))
  })
}
/** The browser's own button. However the entries lie, the page may add at most one step to it. */
const press = async (by: number) => {
  steps = 0
  go(by)
  await settle()
  expect(steps).toBeLessThanOrEqual(1)
}
/** The buyer follows a link from here. */
function open(path: string) {
  entries = [...entries.slice(0, at + 1), { path, state: null }]
  at++
}
function script(by: number) {
  steps++
  go(by)
}

/** Loads the page at the entry the tab is on. */
function load() {
  page?.abort()
  page = new AbortController()
  Object.assign(globalThis, { window: new EventTarget() })
  return backGuard(page.signal)
}

beforeEach(() => {
  entries = [
    { path: "/market", state: null },
    { path: "/", state: {} },
  ]
  at = 1
  answers = true
  steps = 0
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
      back: () => script(-1),
      forward: () => script(1),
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
  window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }))
  back.expect()
  back.hold()
  await press(-1)
  expect([at, onPack()]).toEqual([1, false])
  back.release()
  await press(-1)
  expect(here().path).toBe("/market")
})

// If this breaks, a pack that ends as the page goes away moves the buyer to a page they did not ask for.
test("a page that is going away takes no step, and one Back leaves it after it returns", async () => {
  const back = load()
  back.expect()
  back.hold()
  window.dispatchEvent(new Event("pagehide"))
  back.release()
  await settle()
  expect([at, steps]).toEqual([2, 0])
  window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }))
  await press(-1)
  expect(here().path).toBe("/market")
})

// If this breaks, a buyer whose page finishes loading just as a pack ends lands on the page before Gacha.
test("the page's first pageshow does not double a step back", async () => {
  const back = load()
  back.expect()
  back.hold()
  back.release()
  window.dispatchEvent(new Event("pageshow"))
  await settle()
  expect([at, onPack()]).toEqual([1, false])
})

// If this breaks, a buyer who reloads during a purchase has to press Back twice to leave Gacha.
test("one Back leaves the page after a reload on the pack's entry", async () => {
  load().expect()
  expect([at, onPack()]).toEqual([2, true])
  load()
  await settle()
  await press(-1)
  expect(here().path).toBe("/market")
})

// If this breaks, Back or Forward sends the tab to and fro without end, or no longer reaches a page the buyer opened.
for (const path of ["/", "/profile"])
  for (const restarted of [false, true])
    test(`Back and Forward pass the entry of an ended purchase to and from ${path}${restarted ? " after a restart" : ""}`, async () => {
      const back = load()
      back.expect()
      open(path)
      back.release(false)
      if (restarted) load()
      const visited = []
      for (const by of [-1, 1, -1, -1, 1, 1, 1]) {
        await press(by)
        visited.push(at)
      }
      expect(visited).toEqual([2, 3, 2, 0, 1, 2, 3])
    })
