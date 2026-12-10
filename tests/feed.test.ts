import { afterEach, beforeEach, describe, expect, test } from "bun:test"

import type { LiveChange } from "../src/market/types"

// A stand-in for the browser's EventSource: the test plays the server.
class FakeSource {
  static CLOSED = 2
  static opened: FakeSource[] = []
  readyState = 0
  closed = false
  private handlers = new Map<string, ((event: { data: string }) => void)[]>()
  constructor(readonly url: string) {
    FakeSource.opened.push(this)
  }
  addEventListener(type: string, handler: (event: { data: string }) => void) {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), handler])
  }
  close() {
    this.closed = true
    this.readyState = FakeSource.CLOSED
  }
  fire(type: string, data: unknown = {}) {
    for (const handler of this.handlers.get(type) ?? []) handler({ data: JSON.stringify(data) })
  }
  /** The browser gave up (a non-200 answer): no automatic retry follows. */
  refuse() {
    this.readyState = FakeSource.CLOSED
    this.fire("error")
  }
}

const realTimeout = globalThis.setTimeout
let timers: { run: () => void; ms: number }[] = []
let feed: typeof import("../src/live/feed.ts")
let changes: LiveChange[] = []
let status: boolean[] = []
let load = 0
beforeEach(async () => {
  FakeSource.opened = []
  timers = []
  changes = []
  status = []
  Object.assign(globalThis, {
    EventSource: FakeSource,
    setTimeout: (run: () => void, ms: number) => timers.push({ run, ms }),
  })
  // The feed keeps one connection per page: each test gets its own copy of the module.
  feed = await import(`../src/live/feed.ts?test=${++load}`)
  feed.onLive((change) => changes.push(change))
  feed.onLiveStatus((up) => status.push(up))
})
afterEach(() => {
  Object.assign(globalThis, { setTimeout: realTimeout })
})

describe("the live feed", () => {
  test("opens once at the snapshot's cursor and reports what changed", () => {
    feed.watch(120)
    feed.watch(999)
    expect(FakeSource.opened.map((s) => s.url)).toEqual(["/api/live/stream?cursor=120"])
    const [source] = FakeSource.opened
    source.fire("open")
    source.fire("update", {
      cursor: 121,
      slot: 9,
      action: "update",
      keys: { listing: ["a"], sale: ["b"] },
    })
    source.fire("rollback", { cursor: 122, slot: 8, action: "rollback", keys: {} })
    expect(changes).toEqual([
      { cursor: 121, action: "update", kinds: ["listing", "sale"] },
      { cursor: 122, action: "rollback", kinds: [] },
    ])
    expect(status).toEqual([false, true])
  })

  test("a refused connection is reopened at the last consumed cursor, backing off", () => {
    feed.watch(120)
    const [first] = FakeSource.opened
    first.fire("open")
    first.fire("update", { cursor: 130, keys: { prize: ["x"] } })
    first.refuse()
    expect(status).toEqual([false, true, false])
    expect(timers.map((t) => t.ms)).toEqual([1000])
    timers[0].run()
    expect(FakeSource.opened[1].url).toBe("/api/live/stream?cursor=130")
    expect(changes.at(-1)).toEqual({ cursor: 130, action: "refetch", kinds: [] })
    // Still refused: the next attempt waits twice as long, and a success resets the delay.
    FakeSource.opened[1].refuse()
    expect(timers.map((t) => t.ms)).toEqual([1000, 2000])
    timers[1].run()
    FakeSource.opened[2].fire("open")
    FakeSource.opened[2].refuse()
    expect(timers.at(-1)!.ms).toBe(1000)
  })

  test("a connection the browser is already retrying is left to it", () => {
    feed.watch(5)
    const [source] = FakeSource.opened
    source.fire("open")
    // readyState stays CONNECTING: EventSource reconnects by itself and sends Last-Event-ID.
    source.fire("error")
    expect(timers).toEqual([])
    expect(FakeSource.opened).toHaveLength(1)
    expect(status).toEqual([false, true, false])
  })

  test("a reset reopens at the tail before telling the page to take a new snapshot", () => {
    feed.watch(120)
    const [stale] = FakeSource.opened
    let openAtReset = 0
    feed.onLive((change) => {
      if (change.action === "reset") openAtReset = FakeSource.opened.length
    })
    stale.fire("reset")
    expect(stale.closed).toBe(true)
    expect(FakeSource.opened[1].url).toBe("/api/live/stream")
    expect(changes).toEqual([])
    FakeSource.opened[1].fire("open")
    expect(openAtReset).toBe(2)
    expect(changes).toEqual([{ cursor: null, action: "reset", kinds: [] }])
    // The old connection's late error does not schedule a second reopen.
    stale.refuse()
    expect(timers).toEqual([])
  })

  test("soon() collapses a burst of changes into one refetch", () => {
    let runs = 0
    const cleared: unknown[] = []
    const realClear = globalThis.clearTimeout
    Object.assign(globalThis, { clearTimeout: (id: unknown) => cleared.push(id) })
    const trigger = feed.soon(() => runs++)
    trigger()
    trigger()
    trigger()
    Object.assign(globalThis, { clearTimeout: realClear })
    expect(timers).toHaveLength(3)
    expect(cleared).toHaveLength(3)
    timers.at(-1)!.run()
    expect(runs).toBe(1)
  })
})
