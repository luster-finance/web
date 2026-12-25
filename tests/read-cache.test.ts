import { expect, test } from "bun:test"

import { ReadCache } from "../src/read-cache"

test("shares pending reads and expires fulfilled reads from completion", async () => {
  let now = 0
  const cache = new ReadCache<number>(10, () => now)
  const pending = Promise.withResolvers<number>()
  const first = cache.read("pool", () => pending.promise)
  now = 100
  expect(cache.read("pool", async () => 2)).toBe(first)
  expect(await cache.read("wallet", async () => 3)).toBe(3)
  pending.resolve(1)
  expect(await first).toBe(1)
  now = 109
  expect(await cache.read("pool", async () => 2)).toBe(1)
  now = 110
  expect(await cache.read("pool", async () => 2)).toBe(2)
})

test("retries rejection and keeps an invalidated late read out of the next scope", async () => {
  const cache = new ReadCache<number>(10)
  const failure = await cache
    .read("same account", async () => {
      throw new Error("offline")
    })
    .catch((error: unknown) => error)
  expect(failure).toEqual(new Error("offline"))
  const pending = Promise.withResolvers<number>()
  const beforeSignOut = cache.read("same account", () => pending.promise)
  cache.clear()
  const afterSignIn = cache.read("same account", async () => 2)
  pending.resolve(1)
  expect(await beforeSignOut).toBe(1)
  expect(await afterSignIn).toBe(2)
  expect(await cache.read("same account", async () => 3)).toBe(2)
})

test("keeps the last answer for display until the cache is cleared", async () => {
  let now = 0
  const cache = new ReadCache<number>(10, () => now, true)
  expect(cache.latest("pool")).toBeUndefined()
  await cache.read("pool", async () => 1)
  now = 100
  const pending = Promise.withResolvers<number>()
  const next = cache.read("pool", () => pending.promise)
  expect(cache.latest("pool")).toBe(1)
  cache.clear()
  expect(cache.latest("pool")).toBeUndefined()
  pending.resolve(2)
  await next
  expect(cache.latest("pool")).toBeUndefined()
})

test("keeps no answers unless asked to", async () => {
  const cache = new ReadCache<number>(10)
  await cache.read("coin 1", async () => 1)
  expect(cache.latest("coin 1")).toBeUndefined()
})
