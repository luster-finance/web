import { afterEach, expect, spyOn, test } from "bun:test"

import { networkCost } from "../src/edition/draw-balance"
import { readNetworkCost } from "../src/gacha/network-cost"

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
