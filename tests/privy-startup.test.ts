import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test"

import { loadPrivyProvider } from "./load-privy-provider"

const starts: AbortSignal[] = []
let restoreStart = () => {}
// Privy that never becomes ready: only the site's own limit can end the startup.
beforeEach(async () => {
  const start = spyOn(await loadPrivyProvider(), "start").mockImplementation((_rpc, signal) => {
    starts.push(signal)
    return new Promise<void>((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
    )
  })
  restoreStart = () => start.mockRestore()
})

const globals = ["location", "localStorage"] as const
const prior = globals.map((name) => Object.getOwnPropertyDescriptor(globalThis, name))
afterEach(() => {
  restoreStart()
  jest.useRealTimers()
  globals.forEach((name, index) => {
    const descriptor = prior[index]
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else Reflect.deleteProperty(globalThis, name)
  })
})

async function startup(search: string) {
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: new URL(`http://localhost/${search}`),
  })
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { "privy:token": "synthetic" },
  })
  jest.useFakeTimers()
  const { mountPrivy, session }: typeof import("../src/privy") = await import(
    `../src/privy?startup=${encodeURIComponent(search)}`
  )
  const index = starts.length
  mountPrivy("http://localhost")
  for (let turn = 0; turn < 100 && !starts[index]; turn++) await Promise.resolve()
  const signal = starts[index]
  if (!signal) throw new Error("Privy did not start")
  const pass = async (ms: number) => {
    jest.advanceTimersByTime(ms)
    for (let turn = 0; turn < 10; turn++) await Promise.resolve()
  }
  return { signal, session, pass }
}

test("a slow return from Google keeps signing in instead of stopping halfway", async () => {
  const { signal, session, pass } = await startup(
    "?privy_oauth_code=synthetic&privy_oauth_state=synthetic&privy_oauth_provider=google",
  )
  await pass(30_000)
  expect(signal.aborted).toBe(false)
  expect(session().ready).toBe(false)
  await pass(30_000)
  expect(signal.aborted).toBe(true)
  expect(session().ready).toBe(true)
})

test("an ordinary startup that never answers still gives the sign-in button back", async () => {
  const { signal, session, pass } = await startup("")
  await pass(12_000)
  expect(signal.aborted).toBe(true)
  expect(session().ready).toBe(true)
})
