import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test"

import { clusters } from "../src/clusters"
import { cachedNetworkCost, networkCost } from "../src/edition/draw-balance"
import { readNetworkCost } from "../src/gacha/network-cost"
import { RpcRateLimit } from "../src/gacha/purchase-rpc"
import { memoryStorage } from "./purchase-fixture"

const mocks: { mockRestore(): void }[] = []
afterEach(() => mocks.splice(0).forEach((mock) => mock.mockRestore()))

test("a rate-limited fee read honors the RPC's retry delay", async () => {
  mocks.push(
    spyOn(Date, "now").mockReturnValue(1_000_000),
    spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response("Too many requests", {
          status: 429,
          headers: { "Retry-After": "45" },
        }),
      )
      .mockResolvedValueOnce(new Response("Too many requests", { status: 429 })),
  )
  const first = await readNetworkCost("https://rpc.test").catch((error: unknown) => error)
  const second = await readNetworkCost("https://rpc.test").catch((error: unknown) => error)
  expect(first).toMatchObject({ retryAt: 1_045_000 })
  expect(second).toMatchObject({ retryAt: 1_030_000 })
  // A press retries the same error by the RPC's own header.
  expect(first).toBeInstanceOf(RpcRateLimit)
  expect(first).toMatchObject({ retryAfter: "45" })
})

test("a cost read that hangs is given up, and the next one asks again", async () => {
  const deadline = new AbortController()
  let asked = 0
  const answers = async (_: unknown, init?: RequestInit) => {
    asked++
    if (asked > 1) return Response.json({ result: 1_000_000 })
    return new Promise<Response>((_, reject) =>
      init?.signal?.addEventListener("abort", () => reject(new Error("Timed out"))),
    )
  }
  mocks.push(
    spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal),
    spyOn(globalThis, "fetch").mockImplementation(answers as typeof fetch),
  )
  const hung = networkCost(false).catch(() => "given up")
  await Promise.resolve()
  deadline.abort()
  expect(await Promise.race([hung, new Promise((resolve) => setTimeout(resolve, 100))])).toBe(
    "given up",
  )
  expect((await networkCost(false)).cost).toBe(1_010_002)
  expect(asked).toBe(2)
})

describe("the cost saved for the tab", () => {
  const key = "luster:draw-cost:" + clusters.devnet.rpc
  const now = 1_000_000
  const saved = { cost: 3_000_000, reserve: 890_880, expiresAt: now + 60_000 }
  const previous = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage")
  const use = (value: unknown) =>
    Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value })
  let storage: ReturnType<typeof memoryStorage>
  beforeEach(() => {
    storage = memoryStorage()
    use(storage)
    mocks.push(spyOn(Date, "now").mockReturnValue(now))
  })
  afterEach(() => {
    if (previous) Object.defineProperty(globalThis, "sessionStorage", previous)
    else Reflect.deleteProperty(globalThis, "sessionStorage")
  })

  test("is ignored when it is missing, old, damaged or cannot be read", () => {
    expect(cachedNetworkCost()).toBeUndefined()
    for (const value of [
      "{",
      "null",
      JSON.stringify({ ...saved, expiresAt: now }),
      JSON.stringify({ ...saved, expiresAt: now + 60_001 }),
      JSON.stringify({ ...saved, expiresAt: undefined }),
      JSON.stringify({ ...saved, cost: 0 }),
      JSON.stringify({ ...saved, cost: "3000000" }),
      JSON.stringify({ ...saved, reserve: 0.5 }),
    ]) {
      storage.setItem(key, value)
      expect(cachedNetworkCost(), value).toBeUndefined()
    }
    use({
      getItem() {
        throw new DOMException("Denied", "SecurityError")
      },
    })
    expect(cachedNetworkCost()).toBeUndefined()
  })

  test("answers a screen without a read, while a purchase reads the chain and saves its answer", async () => {
    storage.setItem(key, JSON.stringify(saved))
    const fetch = spyOn(globalThis, "fetch").mockImplementation((async () =>
      Response.json({ result: 2_000_000 })) as unknown as typeof globalThis.fetch)
    mocks.push(fetch)
    expect((await networkCost()).cost).toBe(saved.cost)
    expect(fetch).not.toHaveBeenCalled()
    const fresh = await networkCost(false)
    expect(fresh.cost).toBe(2_010_002)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(cachedNetworkCost()).toEqual(fresh)
  })

  test("is not needed for a read to succeed", async () => {
    use(memoryStorage(true))
    mocks.push(
      spyOn(globalThis, "fetch").mockImplementation((async () =>
        Response.json({ result: 1_000_000 })) as unknown as typeof globalThis.fetch),
    )
    expect((await networkCost(false)).cost).toBe(1_010_002)
    expect(cachedNetworkCost()).toBeUndefined()
  })
})
