import { afterEach, beforeEach, expect, jest, mock, spyOn, test } from "bun:test"

type Probe = { onload?: () => void; onerror?: () => void }
const cancelled = new TypeError("Importing a module script failed.")
const fails = () => Promise.reject(cancelled)

let probes: Probe[] = []
let reload = mock(() => {})
let restore = () => {}
let documents = 0

// One document: its own copy of the module, whether images still load in it, and how it was opened.
async function openDocument({ type = "navigate", vendor = "Apple Computer, Inc." } = {}) {
  spyOn(performance, "getEntriesByType").mockReturnValue([{ type } as PerformanceNavigationTiming])
  Object.defineProperty(navigator, "vendor", { configurable: true, value: vendor })
  probes = []
  reload = mock(() => {})
  const copy: typeof import("../src/leaving-imports.ts") = await import(
    `../src/leaving-imports.ts?document=${++documents}`
  )
  return copy.importWhileStaying
}

const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => "loaded",
    (error: unknown) => error,
  )

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

// A waiting component: "pending" is what keeps the page the server drew.
function watch(promise: Promise<unknown>) {
  const component = { state: "pending", promise }
  promise.then(
    () => (component.state = "loaded"),
    () => (component.state = "failed"),
  )
  return component
}

async function stillLeaving() {
  probes.at(-1)!.onerror!()
  jest.advanceTimersByTime(250)
  await flush()
}

async function stays() {
  probes.at(-1)!.onload!()
  await flush()
}

beforeEach(() => {
  const saved = ["window", "location", "Image"].map(
    (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  )
  const define = (name: string, value: unknown) =>
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
  jest.useFakeTimers()
  define(
    "window",
    Object.assign(new EventTarget(), {
      setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms),
    }),
  )
  define("location", { reload: () => reload() })
  define(
    "Image",
    class {
      constructor() {
        probes.push(this)
      }
    },
  )
  restore = () => {
    jest.useRealTimers()
    mock.restore()
    Reflect.deleteProperty(navigator, "vendor")
    for (const [name, descriptor] of saved)
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
  }
})
afterEach(() => restore())

test("a loaded module is passed on without a look at the page", async () => {
  const importWhileStaying = await openDocument()
  expect(await importWhileStaying(async () => "module")).toBe("module")
  expect(probes).toHaveLength(0)
})

test("a module that fails in a page that stays is an error at once", async () => {
  const importWhileStaying = await openDocument()
  const load = mock(fails)
  const component = watch(importWhileStaying(load))
  await flush()
  await stays()
  expect(await failure(component.promise)).toBe(cancelled)
  expect(load).toHaveBeenCalledTimes(1)
  expect(reload).not.toHaveBeenCalled()
})

test("other engines, which keep their imports while a page leaves, get the error unchanged", async () => {
  const importWhileStaying = await openDocument({ vendor: "Google Inc." })
  expect(await failure(importWhileStaying(fails))).toBe(cancelled)
  expect(probes).toHaveLength(0)
})

test("a module cancelled as the page leaves stays pending, and loads again once the page stays after all", async () => {
  const importWhileStaying = await openDocument()
  const load = mock(async () => "module").mockImplementationOnce(fails)
  const component = watch(importWhileStaying(load))
  await flush()
  for (let i = 0; i < 40; i++) await stillLeaving()
  expect(component.state).toBe("pending")
  expect(load).toHaveBeenCalledTimes(1)
  await stays()
  expect(await component.promise).toBe("module")
  expect(reload).not.toHaveBeenCalled()
})

test("Back to the kept page loads the module again without waiting for an image", async () => {
  const importWhileStaying = await openDocument()
  const load = mock(async () => "module").mockImplementationOnce(fails)
  const component = watch(importWhileStaying(load))
  await flush()
  window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }))
  expect(await component.promise).toBe("module")
})

test("components that fail together share one check and one reload", async () => {
  const importWhileStaying = await openDocument()
  const components = [watch(importWhileStaying(fails)), watch(importWhileStaying(fails))]
  await flush()
  expect(probes).toHaveLength(1)
  await stillLeaving()
  expect(probes).toHaveLength(2)
  // The page stays, both ask again, and WebKit still reports both as failed.
  await stays()
  expect(probes).toHaveLength(3)
  await stays()
  expect(reload).toHaveBeenCalledTimes(1)
  expect(components.map(({ state }) => state)).toEqual(["pending", "pending"])
  // The visitor stopped the reload.
  jest.advanceTimersByTime(30_000)
  await flush()
  expect(components.map(({ state }) => state)).toEqual(["failed", "failed"])
  expect(reload).toHaveBeenCalledTimes(1)
})

test("a page that a reload opened never reloads again", async () => {
  const importWhileStaying = await openDocument({ type: "reload" })
  const component = watch(importWhileStaying(fails))
  await flush()
  await stillLeaving()
  await stays()
  await stays()
  expect(await failure(component.promise)).toBe(cancelled)
  expect(reload).not.toHaveBeenCalled()
})

test("a second departure while the module loads again is waited for, not reloaded over", async () => {
  const importWhileStaying = await openDocument()
  const load = mock(async () => "module")
    .mockImplementationOnce(fails)
    .mockImplementationOnce(fails)
  const component = watch(importWhileStaying(load))
  await flush()
  await stillLeaving()
  await stays()
  expect(load).toHaveBeenCalledTimes(2)
  await stillLeaving()
  expect(component.state).toBe("pending")
  expect(reload).not.toHaveBeenCalled()
  await stays()
  expect(await component.promise).toBe("module")
})

for (const images of ["never answer", "keep failing"] as const)
  test(`the wait ends in the error after 30 seconds, without a reload, when images ${images}`, async () => {
    const importWhileStaying = await openDocument()
    const component = watch(importWhileStaying(fails))
    await flush()
    if (images === "keep failing") for (let i = 0; i < 119; i++) await stillLeaving()
    else jest.advanceTimersByTime(119 * 250)
    await flush()
    expect(component.state).toBe("pending")
    jest.advanceTimersByTime(250)
    expect(await failure(component.promise)).toBe(cancelled)
    // The next page may still be on its way; a reload would cancel it.
    expect(reload).not.toHaveBeenCalled()
  })
