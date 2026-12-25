import { expect, mock, spyOn, test } from "bun:test"

import { frameDocument } from "../src/analytics/document"
import { SIZE } from "../src/inventory/v3"

const analyticsFrame = () => frameDocument("https://testnet.luster.finance", "/frame.js")
const htmlStatus: Partial<Record<string, number>> = {
  "/market": 200,
  "/not-a-page": 404,
  "/not-a-page.v1": 404,
  "/render-error": 500,
}

// Vite provides the renderer at build time.
const render = mock((request: Request) => {
  const { pathname } = new URL(request.url)
  if (pathname === "/analytics/frame") return analyticsFrame()
  // Observe only what the Worker passes to the renderer.
  if (pathname === "/")
    return new Response(request.headers.get("x-luster-preview-rent-return"), {
      headers: { "Content-Type": "text/html" },
    })
  if (pathname === "/rsc-route")
    return new Response("0:[]\n", {
      status: 202,
      headers: { "Content-Type": "text/x-component", Vary: "RSC", "Cache-Control": "no-store" },
    })
  const status = htmlStatus[pathname]
  if (status)
    return new Response(request.method === "HEAD" ? null : `<title>${status}</title>`, {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "default-src 'self'",
        Vary: "Accept-Encoding",
      },
    })
  throw new Error("Fixture route fell through to the renderer")
})
await mock.module("virtual:vinext-worker-entry", () => ({
  default: { fetch: render },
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

test("the preview lists the draw proof states in each language and the purchase of an email buyer", async () => {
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
  for (const fee of ["", "&amp;fee=late", "&amp;fee=raised"])
    expect(html).toContain(`href="/?purchase=ready&amp;login=email${fee}&amp;lang=ja"`)
  for (const locale of ["en", "ja", "zh-CN", "ko"])
    expect(html).toContain(`href="/?purchase=signature-timeout&amp;login=email&amp;lang=${locale}"`)
  for (const fee of ["pending", "unavailable"])
    for (const login of ["", "&amp;login=email"])
      for (const locale of ["en", "ja", "zh-CN", "ko"])
        expect(html).toContain(
          `href="/?purchase=ready&amp;review=draw-again&amp;fee=${fee}${login}&amp;lang=${locale}"`,
        )
})

for (const method of ["GET", "HEAD"]) {
  test(`${method} uses the testnet HTTPS address and retains the path and query`, async () => {
    const { default: application } = await import("../worker/entry")
    render.mockClear()
    for (const path of ["/market?lang=en", "//market/%2F?lang=en&item=a%2Fb&item=c", "/market?"]) {
      const response = await application.fetch(
        new Request(`http://testnet.luster.finance:8080${path}`, { method }),
        {},
        context,
      )
      expect(response.status).toBe(308)
      expect(response.headers.get("location")).toBe(`https://testnet.luster.finance${path}`)
      expect(render).not.toHaveBeenCalled()
    }
    const location = "https://testnet.luster.finance/market?lang=en"
    const https = await application.fetch(new Request(location, { method }), {}, context)
    expect(https.status).toBe(200)
    expect(https.headers.get("location")).toBeNull()
    expect(https.headers.get("strict-transport-security")).toBe("max-age=86400")
    expect(render).toHaveBeenCalledTimes(1)
  })
}

test("testnet redirects page requests before HTTPS returns the route status", async () => {
  const { default: application } = await import("../worker/entry")
  for (const path of ["/not-a-page.v1", "/design-review"]) {
    for (const method of ["GET", "HEAD"]) {
      const response = await application.fetch(
        new Request(`http://testnet.luster.finance${path}`, { method }),
        {},
        context,
      )
      expect(response.status).toBe(308)
      const location = response.headers.get("location")
      expect(location).toBe(`https://testnet.luster.finance${path}`)
      const final = await application.fetch(new Request(location!, { method }), {}, context)
      expect(final.status).toBe(404)
      expect(final.headers.get("location")).toBeNull()
    }
  }
})

test("transport headers are scoped to the testnet page origin and methods", async () => {
  const { default: application } = await import("../worker/entry")
  const { default: preview } = await import("../scripts/pr-preview/worker")
  for (const [worker, url, method] of [
    [application, "http://localhost:5180/market", "GET"],
    [application, "https://other.example/market", "HEAD"],
    [application, "http://testnet.luster.finance/market", "POST"],
    [preview, "http://preview.example/market", "GET"],
  ] as const) {
    const request = new Request(url, { method })
    const response = await worker.fetch(request, {}, context)
    expect(response.status).toBe(200)
    expect(response.headers.get("location")).toBeNull()
    expect(response.headers.get("strict-transport-security")).toBeNull()
  }
  const json = await application.fetch(
    new Request("http://testnet.luster.finance/api/v3/inventory?limit=0"),
    {},
    context,
  )
  expect(json.headers.get("content-type")).toContain("application/json")
  expect(json.headers.get("location")).toBeNull()
  expect(json.headers.get("strict-transport-security")).toBeNull()
  for (const [path, status] of [
    ["/analytics/frame", 200],
    ["/_next/static/chunks/missing.js", 404],
  ] as const) {
    const response = await application.fetch(
      new Request(`http://testnet.luster.finance${path}`),
      {},
      context,
    )
    expect(response.status).toBe(status)
    expect(response.headers.get("location")).toBeNull()
  }
})

test("the Worker preserves HTML error responses and RSC responses", async () => {
  const { default: application } = await import("../worker/entry")
  for (const [path, status] of [
    ["/not-a-page", 404],
    ["/render-error", 500],
  ] as const) {
    const response = await application.fetch(
      new Request(`https://testnet.luster.finance${path}`),
      {},
      context,
    )
    expect(response.status).toBe(status)
    expect(await response.text()).toBe(`<title>${status}</title>`)
    expect(Object.fromEntries(response.headers)).toMatchObject({
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "default-src 'self', frame-ancestors 'none'",
      vary: "Accept-Encoding",
      "strict-transport-security": "max-age=86400",
    })
  }
  const rsc = await application.fetch(
    new Request("http://testnet.luster.finance/rsc-route", { headers: { RSC: "1" } }),
    {},
    context,
  )
  expect(rsc.status).toBe(202)
  expect(await rsc.text()).toBe("0:[]\n")
  expect(Object.fromEntries(rsc.headers)).toEqual({
    "content-type": "text/x-component",
    vary: "RSC",
    "cache-control": "no-store",
  })
})

test("PR preview pages and JSON responses specify their response headers", async () => {
  const { default: preview } = await import("../scripts/pr-preview/worker")
  for (const [path, policy] of [
    [
      "/market",
      "default-src 'self', frame-ancestors 'none', connect-src 'self'; form-action 'none'",
    ],
    ["/purchase-review", "connect-src 'none'; form-action 'none'; frame-ancestors 'none'"],
  ]) {
    const response = await preview.fetch(new Request(`https://preview.example${path}`), {}, context)
    expect(response.headers.get("content-security-policy")).toBe(policy)
    expect(response.headers.get("x-content-type-options")).toBe("nosniff")
    expect(response.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin")
    expect(response.headers.get("permissions-policy")).toBe(
      "camera=(), microphone=(), geolocation=()",
    )
  }
  const response = await preview.fetch(asset(58), {}, context)
  expect(response.headers.get("x-content-type-options")).toBe("nosniff")
  expect(response.headers.get("strict-transport-security")).toBeNull()
})

test("PR preview serves both policies on the analytics frame", async () => {
  const { default: preview } = await import("../scripts/pr-preview/worker")
  const request = new Request("https://preview.example/analytics/frame")
  const response = await preview.fetch(request, {}, context)
  const headers = analyticsFrame().headers
  headers.append("Content-Security-Policy", "connect-src 'self'; form-action 'none'")
  expect(Object.fromEntries(response.headers)).toEqual(Object.fromEntries(headers))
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

test("the page accepts the PR preview fixture of every coin", async () => {
  const { default: preview } = await import("../scripts/pr-preview/worker")
  const location = Object.getOwnPropertyDescriptor(globalThis, "location")
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: new URL("https://example.test/"),
  })
  const reading = spyOn(globalThis, "fetch").mockImplementation(((path: string) =>
    preview.fetch(new Request(new URL(path, "https://example.test")), {}, context)) as typeof fetch)
  try {
    const { assetBySerial, invalidateIndex } = await import("../src/v3/api")
    const ids = new Set<string>()
    for (let serial = 1; serial <= SIZE; serial++) {
      const { asset } = await assetBySerial(serial, false)
      ids.add(asset.id)
    }
    expect(ids.size).toBe(SIZE)
    invalidateIndex()
  } finally {
    reading.mockRestore()
    if (location) Object.defineProperty(globalThis, "location", location)
    else Reflect.deleteProperty(globalThis, "location")
  }
})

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
