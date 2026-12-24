import { expect, test } from "bun:test"

import { safeEvent } from "../src/client-errors/event"
import { ingest } from "../worker/client-errors"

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
    headers: { "Content-Type": "application/x-sentry-envelope" },
    body,
  })
}
function envelope(payload: unknown) {
  return [JSON.stringify({ event_id }), '{"type":"event"}', JSON.stringify(payload)].join("\n")
}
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
test("reports only a known wallet refusal reason to the Worker log", async () => {
  const logs: unknown[] = []
  for (const value of ["wallet_signature", "wallet_signature " + secret]) {
    const raw = { ...event, exception: { values: [{ type: "Error", value }] } }
    const payload = safeEvent(raw, origin)
    const response = await ingest(post(envelope(payload)), { get: async () => null }, (entry) =>
      logs.push(entry),
    )
    expect(response.status).toBe(204)
  }
  expect(logs[0]).toMatchObject({ reason: "wallet_signature" })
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
