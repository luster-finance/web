import { afterEach, describe, expect, test } from "bun:test"

import type { BlockAnswer } from "../src/gacha/block-check"
import {
  purchaseRecord,
  UPDATE_WAIT_MS,
  updateAlone,
  type OpenPurchase,
  type SavedPurchase,
} from "../src/gacha/purchase-record"
import { memoryStorage } from "./purchase-fixture"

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
  const use = (locks: unknown) =>
    Object.defineProperty(globalThis, "navigator", { value: { locks }, configurable: true })
  afterEach(() => {
    Object.defineProperty(globalThis, "navigator", { value: navigator, configurable: true })
  })

  test("is another one than the purchase holds while its wallet is open", async () => {
    const names: string[] = []
    const record = purchaseRecord(memoryStorage(), of, async (name, update) => {
      names.push(name)
      update()
    })
    await record.open(open(1))
    await record.close(open(1).ticket)
    expect(names).toEqual([record.key + ":update", record.key + ":update"])
  })

  test("reports the update as saved before other tabs may go on", async () => {
    let released = false
    use({
      request: (_: string, __: unknown, run: () => Promise<void>) =>
        run().then(() => (released = true)),
    })
    const storage = memoryStorage()
    const record = purchaseRecord(storage, of)
    await record.open(open(1))
    expect(record.read().open).toEqual(open(1))
    expect(released).toBe(false)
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

  test("passes on that the browser refused to save", async () => {
    use({ request: (_: string, __: unknown, run: () => Promise<void>) => run() })
    const record = purchaseRecord(memoryStorage(true), of)
    expect(await record.open(open(1)).catch((error: Error) => error.name)).toBe(
      "QuotaExceededError",
    )
  })

  test("gives up a wait that a stopped tab never ends, and does not write later", async () => {
    let ran = false
    const limits: number[] = []
    const timeout = AbortSignal.timeout.bind(AbortSignal)
    const stop = new AbortController()
    AbortSignal.timeout = (ms) => {
      limits.push(ms)
      return stop.signal
    }
    try {
      use({
        request: (_: string, { signal }: { signal: AbortSignal }) =>
          new Promise((_, reject) =>
            signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
          ),
      })
      const waiting = updateAlone("name", () => (ran = true)).catch((error: Error) => error.name)
      stop.abort(new DOMException("Too long", "TimeoutError"))
      expect(await waiting).toBe("TimeoutError")
    } finally {
      AbortSignal.timeout = timeout
    }
    expect(limits).toEqual([UPDATE_WAIT_MS])
    expect(ran).toBe(false)
  })
})
