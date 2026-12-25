import { expect, mock, test } from "bun:test"

import { BrowserClient, defaultStackParser, makeFetchTransport } from "@sentry/browser"

import { safeEvent } from "../src/client-errors/event"
import { ingest } from "../worker/client-errors"
import type { RateLimiter } from "../worker/env"

const origin = "https://preview.example"
const event_id = "ab".repeat(16)
const release = "12345678-1234-4123-9123-123456789abc"
const secret = "synthetic_private_marker"
const chunk = "/_next/static/chunks/B12x_9-z.js"
const frame = { filename: origin + chunk + "?key=" + secret, lineno: 1, colno: 2, function: secret }
const event = {
  event_id,
  release,
  message: secret,
  request: { headers: { authorization: secret }, data: secret },
  exception: { values: [{ type: "TypeError", value: secret, stacktrace: { frames: [frame] } }] },
  breadcrumbs: [
    ...Array.from({ length: 32 }, () => ({ category: "ui.click", message: secret })),
    { category: "navigation", data: { from: "/?token=" + secret, to: "/profile" } },
    {
      category: "fetch",
      data: { method: "GET", url: "/api/gacha/status?key=" + secret, body: secret },
    },
    { category: "xhr", data: { method: "GET", url: "/api/gacha/status" } },
    { category: "fetch", data: { url: "/api/client-errors" } },
    { category: "fetch", data: { url: "https://www.google-analytics.com/g/collect" } },
  ],
}
function post(body: string) {
  return new Request(origin + "/api/client-errors", {
    method: "POST",
    headers: { "Content-Type": "application/x-sentry-envelope", Origin: origin },
    body,
  })
}
function envelope(payload: unknown) {
  return [JSON.stringify({ event_id }), '{"type":"event"}', JSON.stringify(payload)].join("\n")
}

function intake() {
  const request = post(envelope(event))
  const get = mock(async () => null)
  const log = mock(() => {})
  return { request, bucket: { get }, log }
}

test.each([
  ["without Origin", null, "application/x-sentry-envelope", 403],
  ["from a different Origin", "https://other.example", "text/plain", 403],
  ["with another content type", origin, "text/plain", 415],
] as const)("apply the intake conditions %s", async (_label, source, type, status) => {
  const { request, bucket, log } = intake()
  if (source === null) request.headers.delete("origin")
  else request.headers.set("origin", source)
  request.headers.set("content-type", type)
  const limit = mock(async () => ({ success: true }))

  const response = await ingest(request, bucket, log, { CLIENT_ERROR_IP_LIMITER: { limit } })

  expect(response.status).toBe(status)
  expect(limit).not.toHaveBeenCalled()
  expect(request.bodyUsed).toBe(false)
  expect(bucket.get).not.toHaveBeenCalled()
  expect(log).not.toHaveBeenCalled()
})

test("accept a matching Origin with or without intake limits", async () => {
  const limit = mock<RateLimiter["limit"]>(async () => ({ success: true }))
  for (const limits of [
    {},
    { CLIENT_ERROR_IP_LIMITER: { limit }, CLIENT_ERROR_TOTAL_LIMITER: { limit } },
  ]) {
    const { request, bucket, log } = intake()
    request.headers.set("cf-connecting-ip", "2001:db8:1234:5678::abcd")

    expect((await ingest(request, bucket, log, limits)).status).toBe(204)
    expect(log).toHaveBeenCalledTimes(1)
  }
  expect(limit.mock.calls).toEqual([[{ key: "2001:db8:1234:5678" }], [{ key: "all" }]])
})

test.each([
  ["network count", false, true, 429],
  ["overall count", true, false, 429],
  ["limiter availability", true, null, 503],
] as const)("apply the intake conditions for %s", async (_label, network, total, status) => {
  const { request, bucket, log } = intake()
  const networkLimit = mock(async () => ({ success: network }))
  const totalLimit = mock(async () => {
    if (total === null) throw new Error("limit unavailable")
    return { success: total }
  })

  const response = await ingest(request, bucket, log, {
    CLIENT_ERROR_IP_LIMITER: { limit: networkLimit },
    CLIENT_ERROR_TOTAL_LIMITER: { limit: totalLimit },
  })

  expect(response.status).toBe(status)
  expect(networkLimit).toHaveBeenCalledTimes(1)
  expect(totalLimit).toHaveBeenCalledTimes(network ? 1 : 0)
  expect(request.bodyUsed).toBe(false)
  expect(bucket.get).not.toHaveBeenCalled()
  expect(log).not.toHaveBeenCalled()
})

test("apply the Worker count to requests through the route", async () => {
  const { request, bucket } = intake()
  await mock.module("cloudflare:workers", () => ({
    env: {
      CLIENT_ERROR_MAPS: bucket,
      CLIENT_ERROR_TOTAL_LIMITER: { limit: async () => ({ success: false }) },
    },
  }))
  const { POST } = await import("../src/app/api/client-errors/route")

  expect((await POST(request)).status).toBe(429)
})

const wrangler = Bun.file(new URL("../wrangler.jsonc", import.meta.url))
const config = Bun.JSONC.parse(await wrangler.text()) as {
  ratelimits: { namespace_id: string }[]
}

test("configure the intake counts for the deployed Worker", () => {
  expect(config.ratelimits).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        name: "CLIENT_ERROR_IP_LIMITER",
        simple: { limit: 20, period: 60 },
      }),
      expect.objectContaining({
        name: "CLIENT_ERROR_TOTAL_LIMITER",
        simple: { limit: 120, period: 60 },
      }),
    ]),
  )
})

test("give each Worker rate limit its own namespace", () => {
  const namespaces = config.ratelimits.map((limit) => limit.namespace_id)
  expect(new Set(namespaces).size).toBe(namespaces.length)
})

test("send only whitelisted exception fields, local frames and the last thirty operations", () => {
  const clean = safeEvent(event, origin)
  expect(clean?.breadcrumbs).toHaveLength(30)
  expect(clean?.breadcrumbs?.slice(-3).map((b) => b.category)).toEqual([
    "navigation",
    "fetch",
    "xhr",
  ])
  expect(clean?.exception?.values?.[0].stacktrace?.frames?.[0].filename).toBe(chunk)
  expect(JSON.stringify(clean)).not.toContain(secret)
})

test("logs the block mismatch name without the exception text, ticket or wallet address", async () => {
  const ticket = "9pQmZ4vYcN8sKdE2wXbT6hRfL3gJuA7yPnMoV5iC4RtZ"
  const wallet = "cGfHiC6Kgg3FpFZvgwGcswsCRtp4aBP2fzuXRQPizuN"
  const error = new Error(`Unexpected proof ${ticket} for ${wallet}`)
  error.name = "BlockValueMismatch"
  const sdk = new BrowserClient({
    integrations: [],
    stackParser: defaultStackParser,
    transport: makeFetchTransport,
  })
  const raw = { ...event, ...(await sdk.eventFromException(error)) }
  expect(raw.exception?.values?.[0]).toMatchObject({ type: error.name, value: error.message })
  const clean = safeEvent(raw, origin)
  expect(clean?.exception.values[0].type).toBe("BlockValueMismatch")

  const logs: unknown[] = []
  const response = await ingest(post(envelope(raw)), { get: async () => null }, (entry) =>
    logs.push(entry),
  )
  expect(response.status).toBe(204)
  expect(logs).toMatchObject([{ message: "client-error", exception: "BlockValueMismatch" }])
  for (const text of ["Unexpected proof", ticket, wallet]) {
    expect(JSON.stringify(clean)).not.toContain(text)
    expect(JSON.stringify(logs)).not.toContain(text)
  }
})

test("reports only a known wallet refusal reason to the Worker log", async () => {
  const logs: unknown[] = []
  for (const value of ["wallet_version", "wallet_version " + secret]) {
    const raw = { ...event, exception: { values: [{ type: "Error", value }] } }
    const payload = safeEvent(raw, origin)
    const response = await ingest(post(envelope(payload)), { get: async () => null }, (entry) =>
      logs.push(entry),
    )
    expect(response.status).toBe(204)
  }
  expect(logs[0]).toMatchObject({ reason: "wallet_version" })
  expect(logs[1]).not.toHaveProperty("reason")
  expect(JSON.stringify(logs)).not.toContain(secret)
})
test("correlate the envelope with a private map, preserving safe generated positions on a miss", async () => {
  const keys: string[] = []
  const logs: unknown[] = []
  const map = JSON.stringify({
    version: 3,
    sources: ["../../../../src/i18n/switcher.tsx"],
    names: [],
    mappings: "CAEG",
  })
  const bucket = {
    async get(key: string) {
      keys.push(key)
      return keys.length === 1 ? { size: map.length, text: async () => map } : null
    },
  }
  for (let i = 0; i < 2; i++) {
    expect((await ingest(post(envelope(event)), bucket, (x) => logs.push(x))).status).toBe(204)
  }
  expect(keys).toEqual(Array(2).fill("client-errors/" + release + chunk + ".map"))
  expect(logs[0]).toMatchObject({
    event_id,
    release,
    exception: "TypeError",
    frames: [
      {
        filename: chunk,
        lineno: 1,
        colno: 2,
        original: { file: "src/i18n/switcher.tsx", line: 3, column: 4 },
      },
    ],
  })
  expect(logs[1]).toMatchObject({ frames: [{ filename: chunk, lineno: 1, colno: 2 }] })
  expect(JSON.stringify(logs)).not.toContain(secret)
})
test("reject malformed, excessive and ambiguous envelopes before reading storage or logging", async () => {
  for (const body of [
    "",
    envelope(event) + "\n{}",
    envelope({ ...event, release: "../bad" }),
    envelope({ ...event, event_id: "cd".repeat(16) }),
    " ".repeat(32769),
  ]) {
    const res = await ingest(
      post(body),
      {
        get: () => {
          throw Error("unexpected read")
        },
      },
      () => {
        throw Error("unexpected log")
      },
    )
    expect([400, 413]).toContain(res.status)
  }
})

test("validates the complete diagnostic envelope", async () => {
  const [header, item, payload] = envelope(event).split("\n")
  const keys: string[] = []
  const logs: unknown[] = []
  const response = await ingest(
    post([header.slice(0, -1), item, payload].join("\n")),
    {
      get: async (key) => {
        keys.push(key)
        return null
      },
    },
    (entry) => logs.push(entry),
  )
  expect(response.status).toBe(400)
  expect(keys).toEqual([])
  expect(logs).toEqual([])
})

test("foreign and unrecognized frames stay anonymous and only four unique chunks reach R2", async () => {
  const filenames = [
    "https://external.invalid" + chunk,
    origin + "/wallet/" + secret,
    ...Array.from({ length: 7 }, (_, i) => "/_next/static/chunks/abcdefg" + i + ".js"),
  ]
  const raw = {
    ...event,
    exception: {
      values: [
        {
          type: secret,
          stacktrace: {
            frames: filenames.map((filename) => ({ ...frame, filename })),
          },
        },
      ],
    },
  }
  const keys: string[] = [],
    logs: unknown[] = []
  const response = await ingest(
    post(envelope(raw)),
    {
      get: async (key) => {
        keys.push(key)
        return {
          size: 3 * 1024 * 1024,
          text: async () => {
            throw Error("oversized object")
          },
        }
      },
    },
    (entry) => logs.push(entry),
  )
  expect(response.status).toBe(204)
  expect(keys).toEqual(
    filenames
      .slice(-4)
      .reverse()
      .map((filename) => "client-errors/" + release + filename + ".map"),
  )
  expect(logs[0]).toMatchObject({
    exception: "Error",
    frames: filenames.map((filename) => ({
      filename: filename.startsWith("/") ? filename : "[unknown]",
      lineno: 1,
      colno: 2,
    })),
  })
  expect(JSON.stringify(logs)).not.toContain(secret)
})
