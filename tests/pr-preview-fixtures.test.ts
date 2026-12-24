import { expect, mock, spyOn, test } from "bun:test"

// Vite provides the renderer at build time. Observe only what the Worker passes to it.
await mock.module("virtual:vinext-worker-entry", () => ({
  default: {
    fetch(request: Request) {
      if (new URL(request.url).pathname === "/")
        return new Response(request.headers.get("x-luster-preview-rent-return"), {
          headers: { "Content-Type": "text/html" },
        })
      throw new Error("Fixture route fell through to the renderer")
    },
  },
}))

const asset = (serial: number) => new Request(`https://example.test/api/v3/assets/${serial}`)
const context = { waitUntil() {} }

test("only the preview URL switches the rent policy passed to the renderer for this request", async () => {
  const { default: preview } = await import("../scripts/pr-preview/worker")
  const fetchPage = (query: string, header: string) =>
    preview.fetch(
      new Request("https://example.test/" + query, {
        headers: { "x-luster-preview-rent-return": header },
      }),
      {},
      context,
    )
  expect(await (await fetchPage("?rent=returned", "0")).text()).toBe("1")
  expect(await (await fetchPage("?rent=before", "1")).text()).toBe("0")
  expect(await (await fetchPage("", "1")).text()).toBe("0")
})

test("the preview lists the three draw proof states in each language", async () => {
  const { default: preview } = await import("../scripts/pr-preview/worker")
  const response = await preview.fetch(
    new Request("https://example.test/purchase-review"),
    {},
    context,
  )
  expect(response.status).toBe(200)
  const html = await response.text()
  for (const status of ["checking", "unavailable", "mismatch"])
    for (const locale of ["en", "ja", "zh-CN", "ko"])
      expect(html).toContain(`href="/?draw-proof=${status}&amp;lang=${locale}"`)
})

test("ordinary PR previews return fixture data for the unavailable and slow design-review coins", async () => {
  const { default: preview } = await import("../scripts/pr-preview/worker")
  const timing = spyOn(globalThis, "setTimeout")
  try {
    for (const serial of [58, 59]) {
      const response = await preview.fetch(asset(serial), {}, context)
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({
        asset: { serial, minted: true, inEscrow: true },
      })
    }
    expect(timing).not.toHaveBeenCalled()
  } finally {
    timing.mockRestore()
  }
}, 10_000)

test("PR previews reject writes to fixture APIs", async () => {
  const { default: preview } = await import("../scripts/pr-preview/worker")
  const request = new Request("https://example.test/api/v3/events", { method: "POST" })
  expect((await preview.fetch(request, {}, context)).status).toBe(405)
})

test("PR previews reject GET requests to APIs outside the allowlist", async () => {
  const { default: preview } = await import("../scripts/pr-preview/worker")
  const request = new Request("https://example.test/api/v3/refresh")
  expect((await preview.fetch(request, {}, context)).status).toBe(404)
})

test("design review keeps the unavailable and delayed activity scenarios", async () => {
  const { default: application } = await import("../worker/entry")
  const immediate = new Proxy(globalThis.setTimeout, {
    apply(target, receiver, [callback, , ...args]) {
      return Reflect.apply(target, receiver, [callback, 0, ...args])
    },
  })
  const timing = spyOn(globalThis, "setTimeout").mockImplementation(immediate)
  const previousMode = process.env.MODE
  process.env.MODE = "design-review"
  try {
    const unavailable = await application.fetch(asset(58), {}, context)
    expect(unavailable.status).toBe(503)
    expect(await unavailable.json()).toEqual({ error: "Design review: index unavailable" })
    expect((await application.fetch(asset(59), {}, context)).status).toBe(200)
    expect(timing.mock.calls.map((call) => call[1])).toEqual([8_000])
  } finally {
    if (previousMode === undefined) delete process.env.MODE
    else process.env.MODE = previousMode
    timing.mockRestore()
  }
})
