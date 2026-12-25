import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test"

import type { BlockAnswer } from "../src/gacha/block-check"
import {
  purchaseRecord,
  SHARE_MS,
  UPDATE_WAIT_MS,
  type OpenPurchase,
  type SavedPurchase,
} from "../src/gacha/purchase-record"
import { holdLock, memoryStorage, tabLocks } from "./purchase-fixture"

const buyer = "buyer"
const of = { program: "program", buyer }
const open = (id: number): OpenPurchase => ({
  requestId: String(id).repeat(32),
  ticket: String(id).repeat(44),
  paid: 120_000,
  signature: String(id).repeat(88),
  lastValidBlockHeight: 900,
})
const coin = (id: number): SavedPurchase => ({
  serial: id,
  poolBefore: 100,
  buyer,
  ticket: String(id).repeat(44),
  blockValue: "value",
  slot: 5,
  at: id,
  signature: "settled " + id,
})
const refund = (id: number) => ({
  ticket: String(id).repeat(44),
  paid: 120_000,
  at: id,
  signature: "returned " + id,
})
const matched: BlockAnswer = { kind: "matched" }

type PurchaseTab = ReturnType<typeof purchaseRecord>
/** Two tabs of one browser. The second one updates the record between the first one's read and its write. */
function overlappingTabs() {
  const storage = memoryStorage()
  let between: (() => unknown) | undefined
  const reading = {
    ...storage,
    getItem(key: string) {
      const value = storage.getItem(key)
      const run = between
      between = undefined
      run?.()
      return value
    },
  }
  const first = purchaseRecord(reading, of, storage.alone)
  const second = purchaseRecord(storage, of, storage.alone)
  const overlap = async (
    update: (tab: PurchaseTab) => unknown,
    other: (tab: PurchaseTab) => unknown,
  ) => {
    let theirs: unknown
    between = () => (theirs = other(second))
    await update(first)
    await theirs
    return second.read()
  }
  return { first, overlap }
}

describe("updates of two tabs that overlap", () => {
  test("keep a new purchase and the result of an earlier one", async () => {
    const { overlap } = overlappingTabs()
    expect(
      await overlap(
        (tab) => tab.open(open(2)),
        (tab) => tab.deliver(coin(1).ticket, coin(1)),
      ),
    ).toEqual({ open: open(2), results: [coin(1)], refunds: [] })
  })

  test("keep a result and a new purchase", async () => {
    const { overlap } = overlappingTabs()
    expect(
      await overlap(
        (tab) => tab.deliver(coin(1).ticket, coin(1), true),
        (tab) => tab.open(open(2)),
      ),
    ).toEqual({ open: open(2), results: [coin(1)], refunds: [] })
  })

  test("keep a refund and a result", async () => {
    const { overlap } = overlappingTabs()
    expect(
      await overlap(
        (tab) => tab.close(refund(1).ticket, { refunded: refund(1) }),
        (tab) => tab.deliver(coin(2).ticket, coin(2)),
      ),
    ).toEqual({ results: [coin(2)], refunds: [refund(1)] })
  })

  test("keep that a purchase arrived and the result of an earlier one", async () => {
    const { first, overlap } = overlappingTabs()
    await first.open(open(2))
    expect(
      await overlap(
        (tab) => tab.confirm(open(2).signature),
        (tab) => tab.deliver(coin(1).ticket, coin(1)),
      ),
    ).toEqual({ open: { ...open(2), confirmed: true }, results: [coin(1)], refunds: [] })
  })

  test("keep the block check of one coin and the result of another", async () => {
    const { first, overlap } = overlappingTabs()
    await first.deliver(coin(1).ticket, coin(1))
    const { results } = await overlap(
      (tab) => tab.check(coin(1).ticket, matched),
      (tab) => tab.deliver(coin(2).ticket, coin(2)),
    )
    expect(results).toEqual([coin(2), { ...coin(1), check: matched }])
  })
})

describe("the update lock of the browser", () => {
  const { navigator } = globalThis
  const timeout = AbortSignal.timeout.bind(AbortSignal)
  const use = (locks: unknown) =>
    Object.defineProperty(globalThis, "navigator", { value: { locks }, configurable: true })
  const settle = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve()
  }
  const pass = async (ms: number) => {
    jest.advanceTimersByTime(ms)
    await settle()
  }
  beforeEach(() => {
    jest.useFakeTimers()
    use(tabLocks())
    // The runner's own timeouts do not follow its fake clock.
    AbortSignal.timeout = (ms) => {
      const stop = new AbortController()
      setTimeout(() => stop.abort(new DOMException("Too long", "TimeoutError")), ms)
      return stop.signal
    }
  })
  afterEach(() => {
    jest.useRealTimers()
    AbortSignal.timeout = timeout
    Object.defineProperty(globalThis, "navigator", { value: navigator, configurable: true })
  })

  test("is another one than the purchase holds while its wallet is open", async () => {
    const names: string[] = []
    const record = purchaseRecord(memoryStorage(), of, async (name, update) => {
      names.push(name)
      return update()
    })
    await record.open(open(1))
    await record.close(open(1).ticket)
    expect(names).toEqual([record.key + ":update", record.key + ":update"])
  })

  test("keeps the next update waiting until a write has reached the other tabs, in the same tab too", async () => {
    const record = purchaseRecord(memoryStorage(), of)
    await record.open(open(2))
    expect(record.read().open).toEqual(open(2))
    let second = false
    void record.deliver(coin(1).ticket, coin(1)).then(() => (second = true))
    await pass(SHARE_MS - 1)
    expect(second).toBe(false)
    expect(record.read().results).toEqual([])
    await pass(1)
    expect(second).toBe(true)
    expect(record.read()).toEqual({ open: open(2), results: [coin(1)], refunds: [] })
  })

  test("is free again at once after an update that wrote nothing", async () => {
    const record = purchaseRecord(memoryStorage(), of)
    let saved = false
    void record
      .check(coin(1).ticket, matched)
      .then(() => record.open(open(1)))
      .then(() => (saved = true))
    await settle()
    expect(saved).toBe(true)
  })

  test("writes nothing when what the update needs no longer holds", async () => {
    const record = purchaseRecord(memoryStorage(), of)
    expect(await record.open(open(1), () => false)).toBe(false)
    expect(record.read().open).toBeUndefined()
    expect(await record.open(open(1), () => true)).toBe(true)
    await pass(SHARE_MS)
    expect(await record.close(open(1).ticket, { refunded: refund(1), still: () => false })).toBe(
      false,
    )
    expect(record.read()).toEqual({ open: open(1), results: [], refunds: [] })
  })

  test("writes nothing without Web Locks, or when asking for one fails", async () => {
    for (const locks of [
      undefined,
      { request: () => Promise.reject(new DOMException("Denied", "SecurityError")) },
    ]) {
      use(locks)
      const record = purchaseRecord(memoryStorage(), of)
      expect(await record.open(open(1)).catch(() => "refused")).toBe("refused")
      expect(record.read().open).toBeUndefined()
    }
  })

  test("passes on that the browser refused to save, and is free again", async () => {
    const record = purchaseRecord(memoryStorage(true), of)
    const refused = () => record.open(open(1)).catch((error: Error) => error.name)
    expect(await refused()).toBe("QuotaExceededError")
    expect(await refused()).toBe("QuotaExceededError")
  })

  test("gives up behind a stopped tab after five seconds, and never writes later", async () => {
    const storage = memoryStorage()
    const record = purchaseRecord(storage, of)
    const release = holdLock(globalThis.navigator.locks as never, record.key + ":update")
    let ended: string | undefined
    void record.open(open(1)).catch((error: Error) => (ended = error.name))
    await pass(UPDATE_WAIT_MS - 1)
    expect(ended).toBeUndefined()
    await pass(1)
    expect(UPDATE_WAIT_MS).toBe(5_000)
    expect(ended).toBe("TimeoutError")
    release()
    await pass(SHARE_MS)
    expect(record.read().open).toBeUndefined()
    // The request that gave up does not keep the lock from the next one.
    expect(await record.open(open(2))).toBe(true)
  })
})
