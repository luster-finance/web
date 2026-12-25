import { afterEach, beforeEach, expect, jest, mock, spyOn, test } from "bun:test"

import { ReadCache } from "../src/read-cache"

let api: typeof import("../src/v3/api")
beforeEach(async () => {
  const location = Object.getOwnPropertyDescriptor(globalThis, "location")
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: new URL("http://localhost/"),
  })
  try {
    api = await import("../src/v3/api")
  } finally {
    if (location) Object.defineProperty(globalThis, "location", location)
    else Reflect.deleteProperty(globalThis, "location")
  }
  jest.useFakeTimers()
})
afterEach(() => {
  api.invalidateIndex()
  jest.useRealTimers()
})

const pool = { limit: 1 }
const inventory = (serial: number) => ({ items: [{ serial }] })
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

for (const stage of ["headers", "body"] as const) {
  test(`a GET stalled at ${stage} expires, then a new read wins over the late answer`, async () => {
    const headers = Promise.withResolvers<Response>()
    const body = Promise.withResolvers<Uint8Array>()
    const oldResponse = new Response(
      new ReadableStream({
        async start(controller) {
          controller.enqueue(await body.promise)
          controller.close()
        },
      }),
    )
    if (stage === "body") headers.resolve(oldResponse)
    const fetching = spyOn(globalThis, "fetch")
      .mockReturnValueOnce(headers.promise)
      .mockResolvedValueOnce(Response.json(inventory(12)))
    try {
      const failed = mock()
      const first = api.inventory(pool)
      void first.catch(failed)
      expect(api.inventory(pool)).toBe(first)
      await settle()

      jest.advanceTimersByTime(api.INDEX_READ_MS - 1)
      await settle()
      expect(failed).not.toHaveBeenCalled()
      expect(fetching.mock.calls[0]?.[1]?.signal?.aborted).toBe(false)

      jest.advanceTimersByTime(1)
      await settle()
      expect(failed).toHaveBeenCalledWith(expect.objectContaining({ status: 0 }))
      expect(fetching.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)

      expect((await api.inventory(pool)).items[0]?.serial).toBe(12)
      headers.resolve(oldResponse)
      body.resolve(new TextEncoder().encode(JSON.stringify(inventory(99))))
      await settle()
      expect(api.latestPool()?.items[0]?.serial).toBe(12)
      expect((await api.inventory(pool)).items[0]?.serial).toBe(12)
      expect(fetching).toHaveBeenCalledTimes(2)
    } finally {
      fetching.mockRestore()
    }
  })
}

for (const result of ["success", "failure"] as const) {
  test(`a read can replace an aged pending request and keep the new answer after its ${result}`, async () => {
    let now = 0
    const cache = new ReadCache<number>(9_000, () => now, true, 5_000)
    const old = Promise.withResolvers<number>()
    const first = cache.read("pool", () => old.promise)
    now = 100
    expect(cache.read("pool", async () => 2)).toBe(first)

    now = 9_000
    const replacement = cache.read("pool", async () => 2)
    expect(replacement).not.toBe(first)
    expect(await replacement).toBe(2)

    if (result === "success") old.resolve(1)
    else old.reject(new Error("offline"))
    await first.catch(() => {})
    expect(cache.latest("pool")).toBe(2)
    expect(cache.read("pool", async () => 3)).toBe(replacement)
  })
}

test("a slow GET still populates the inventory cache", async () => {
  const response = Promise.withResolvers<Response>()
  const fetching = spyOn(globalThis, "fetch").mockReturnValue(response.promise)
  try {
    const read = api.inventory(pool)
    await settle()
    jest.advanceTimersByTime(api.INDEX_READ_MS - 1)
    response.resolve(Response.json(inventory(12)))
    expect((await read).items[0]?.serial).toBe(12)
    expect(api.latestPool()?.items[0]?.serial).toBe(12)
  } finally {
    fetching.mockRestore()
  }
})

test("an incomplete coin read can retry and accept a coin the index has not seen", async () => {
  const pool = "EUr22n9XtnfKPqJoZCQNj4W1fLQ3TEY5QHpWQ3t9svsr"
  const index = {
    indexedSlot: null,
    indexedAt: null,
    ageMs: null,
    backlog: 0,
    scanning: false,
    historyError: null,
    lastError: null,
    lastErrorAt: null,
    running: false,
    pool: null,
  }
  const detail = {
    pool,
    index,
    asset: { serial: 12, id: pool, indexed: false, minted: false },
    history: [],
  }
  const fetching = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ ...detail, history: [null] }))
    .mockResolvedValueOnce(Response.json(detail))
  const warning = spyOn(console, "warn").mockImplementation(() => {})
  try {
    const failure = await api.assetBySerial(12).catch((error: unknown) => error)
    expect(failure).toMatchObject({ status: 200 })
    expect(await api.assetBySerial(12)).toEqual(detail)
    expect(fetching).toHaveBeenCalledTimes(2)
  } finally {
    warning.mockRestore()
    fetching.mockRestore()
  }
})

test("POST refresh can finish after the GET deadline and only invalidates when it finishes", async () => {
  const response = Promise.withResolvers<Response>()
  const fetching = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(inventory(12)))
    .mockReturnValueOnce(response.promise)
  try {
    await api.inventory(pool)
    const done = mock()
    const refreshing = api.refresh({ force: true })
    void refreshing.then(done, done)
    await settle()
    jest.advanceTimersByTime(api.INDEX_READ_MS + 1)
    await settle()
    expect(done).not.toHaveBeenCalled()
    expect(api.latestPool()?.items[0]?.serial).toBe(12)
    expect(fetching.mock.calls[1]).toEqual([
      "/api/v3/refresh?force=1",
      expect.objectContaining({ method: "POST" }),
    ])

    response.resolve(Response.json({ result: {} }))
    expect(await refreshing).toEqual({ result: {} })
    expect(api.latestPool()).toBeUndefined()
  } finally {
    fetching.mockRestore()
  }
})

test("inventory recovery and purchase delivery finish on their own schedules", async () => {
  const pendingRead = Promise.withResolvers<Response>()
  const followUp = Promise.withResolvers<Response>()
  const retryAfterMs = 12_000
  const fetching = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ result: { skipped: "fresh", retryAfterMs } }))
    .mockReturnValueOnce(pendingRead.promise)
    .mockResolvedValueOnce(Response.json(inventory(12)))
    .mockReturnValueOnce(followUp.promise)
    .mockResolvedValueOnce(Response.json(inventory(29)))
  const readFailed = mock()
  const serials: number[] = []
  const lifetime = new AbortController()
  const methods = () => fetching.mock.calls.map(([, init]) => init?.method ?? "GET")
  const delivery = api.refreshAfterDraw(lifetime.signal, () => {
    void api.inventory(pool).then((data) => serials.push(data.items[0].serial), readFailed)
  })
  void delivery.catch(() => {})
  try {
    await settle()
    expect(methods()).toEqual(["POST", "GET"])
    jest.advanceTimersByTime(api.INDEX_READ_MS)
    await settle()
    expect(readFailed).toHaveBeenCalledWith(expect.objectContaining({ status: 0 }))
    expect(fetching.mock.calls[1][1]?.signal?.aborted).toBe(true)
    expect((await api.inventory(pool)).items[0].serial).toBe(12)

    jest.advanceTimersByTime(retryAfterMs - api.INDEX_READ_MS - 1)
    await settle()
    expect(methods()).toEqual(["POST", "GET", "GET"])
    jest.advanceTimersByTime(1)
    await settle()
    expect(methods()).toEqual(["POST", "GET", "GET", "POST"])

    jest.advanceTimersByTime(api.INDEX_READ_MS + 1)
    await settle()
    expect(fetching.mock.calls[3][1]?.signal?.aborted).toBe(false)
    expect(api.latestPool()?.items[0]?.serial).toBe(12)
    followUp.resolve(Response.json({ result: { indexedSlot: 1010 } }))
    await delivery
    await settle()
    expect(serials).toEqual([29])
    expect(methods()).toEqual(["POST", "GET", "GET", "POST", "GET"])
  } finally {
    lifetime.abort()
    pendingRead.resolve(Response.json(inventory(99)))
    followUp.resolve(Response.json({ result: {} }))
    fetching.mockRestore()
  }
})
