import { afterEach, beforeEach, expect, spyOn, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { checkEdge, mainPages } from "../scripts/release/assets-check"
import * as releaseClock from "../scripts/release/clock"

const hash = (content: string) => Bun.SHA256.hash(content, "hex")
const chunk = "_next/static/chunks/next.js"
const statics = { "chunks/next.js": hash("fixture") }
const files: Record<string, string> = {
  [chunk]: "fixture",
  "favicon.svg": "new",
  "fonts/same.woff2": "same",
}
let dist: string
let reads: Record<string, number>
/** Answers in place of the served files, for the nth read of a path. */
let answer: (path: string, read: number) => Response | undefined
let server: ReturnType<typeof Bun.serve>
const headers = { "CF-Ray": "fixture-TST", "Cache-Control": "no-store" }
const page = (file: string) =>
  new Response(`<html><script src="/_next/static/${file}"></script></html>`, {
    headers: { ...headers, "Content-Type": "text/html; charset=utf-8" },
  })

beforeEach(() => {
  dist = mkdtempSync(join(tmpdir(), "luster-release-edge-"))
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dist, "client", path, ".."), { recursive: true })
    writeFileSync(join(dist, "client", path), content)
  }
  reads = {}
  answer = () => undefined
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = decodeURIComponent(new URL(request.url).pathname)
      reads[path] = (reads[path] ?? 0) + 1
      const special = answer(path, reads[path])
      if (special) return special
      if (mainPages.includes(path)) return page("chunks/next.js")
      const content = files[path.slice(1)]
      if (content === undefined) return new Response(null, { status: 404, headers })
      const type = path.endsWith(".js") ? "text/javascript" : "application/octet-stream"
      return new Response(content, { headers: { ...headers, "Content-Type": type } })
    },
  })
})
afterEach(async () => {
  await server.stop(true)
  rmSync(dist, { recursive: true, force: true })
})

const before = (changes: Record<string, string>) =>
  Object.fromEntries(
    Object.entries({ ...files, ...changes }).map(([path, content]) => [
      `client/${path}`,
      hash(content),
    ]),
  )
const check = (
  previous?: Record<string, string>,
  promotion?: { rollout: string; version: string; confirmedAt: number },
) =>
  checkEdge(server.url.origin, [{ name: "fixture", colo: "TST" }], {
    dist,
    before: previous,
    manifest: { previous: {}, next: statics },
    previousActive: {},
    pages: mainPages,
    pageStatic: statics,
    probeID: "probe",
    promotion,
  })
const old = () => new Response("old", { headers })

test("a late missing candidate file restarts the bridge observation window", async () => {
  const rollout = "web-aaaaaaaaaaaa-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
  const version = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
  let elapsed = 0
  const start = Date.now()
  const { sleep } = Bun
  const now = Date.now
  const clock = spyOn(releaseClock, "monotonicMs").mockImplementation(() => elapsed)
  Date.now = () => start + elapsed
  Bun.sleep = async (duration) => {
    elapsed += Number(duration)
  }
  answer = (path) => {
    if (path === "/_next/static/release-bridge")
      return new Response(rollout, { headers: { ...headers, "x-luster-release-bridge": rollout } })
    if (path === "/" + chunk && elapsed === 115_000)
      return new Response(null, { status: 404, headers })
  }
  try {
    const result = await check(before({}), { rollout, version, confirmedAt: 0 })
    expect(result.passed).toBe(true)
    expect(elapsed).toBeGreaterThanOrEqual(180_000)
    expect(result).toMatchObject({
      promotion: {
        matchingSince: new Date(start + 120_000).toISOString(),
        rows: [
          {
            name: "fixture",
            firstObservedAt: expect.any(String),
            lastObservedAt: expect.any(String),
            failures: [
              {
                path: "/" + chunk,
                status: 404,
                colo: "TST",
                version: "unknown",
                observer: "fixture",
                at: expect.any(String),
              },
            ],
          },
        ],
      },
    })
    expect(result.promotion!.rows[0].reads).toBeGreaterThan(2)

    elapsed = 0
    answer = (path) => {
      if (path !== "/_next/static/release-bridge") return
      const mismatches: Record<string, string>[] = [
        { "CF-Ray": "fixture-BAD" },
        { "x-luster-worker-version": "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb" },
        {},
      ]
      const mismatch = Math.round(elapsed / 5_000) % mismatches.length
      return new Response(mismatch === 2 ? "unrelated response" : rollout, {
        headers: { ...headers, "x-luster-release-bridge": rollout, ...mismatches[mismatch] },
      })
    }
    const expired = await check(before({}), { rollout, version, confirmedAt: 0 })
    expect(expired.passed).toBe(false)
    expect(elapsed).toBe(300_000)

    elapsed = 0
    answer = (path) => {
      if (path !== "/_next/static/release-bridge") return
      return new Response(rollout, {
        headers: {
          ...headers,
          "x-luster-release-bridge": rollout,
          "x-luster-worker-version": "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
        },
      })
    }
    expect((await check(before({}), { rollout, version, confirmedAt: 0 })).passed).toBe(false)
    expect(elapsed).toBe(300_000)

    elapsed = 0
    Date.now = () => start + elapsed + 90_000
    answer = (path) => {
      if (path === "/_next/static/release-bridge")
        return new Response(rollout, {
          headers: { ...headers, "x-luster-release-bridge": rollout },
        })
    }
    expect((await check(before({}), { rollout, version, confirmedAt: 0 })).passed).toBe(true)
    expect(elapsed).toBe(120_000)
  } finally {
    clock.mockRestore()
    Date.now = now
    Bun.sleep = sleep
  }
})

test("suspension breaks the bridge observation window and counts against the deadline", async () => {
  const rollout = "web-aaaaaaaaaaaa-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
  const version = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
  const originalNow = Date.now
  const wall = originalNow()
  const clock = performance.now.bind(performance)
  const { sleep } = Bun
  let running = 0
  let suspended = 0
  let suspendFor = 90_000
  let acceptedAt: number[] = []
  const kernel = spyOn(releaseClock, "monotonicMs").mockImplementation(() => running + suspended)
  performance.now = () => running
  Bun.sleep = async (delay) => {
    if (running === 115_000) suspended = suspendFor
    running += Number(delay)
  }
  Date.now = () => wall + running + suspended
  answer = (path) => {
    if (path !== "/_next/static/release-bridge") return
    acceptedAt.push(running + suspended)
    return new Response(rollout, { headers: { ...headers, "x-luster-release-bridge": rollout } })
  }
  try {
    for (const delay of [90_000, 15_000]) {
      running = suspended = 0
      suspendFor = delay
      acceptedAt = []
      const result = await check(before({}), { rollout, version, confirmedAt: 0 })
      const restartedAt = 120_000 + delay
      expect(result.promotion).toMatchObject({
        passed: true,
        matchingSince: new Date(wall + restartedAt).toISOString(),
        expiresAt: restartedAt + 80_000,
      })
      expect(acceptedAt).toContain(restartedAt + 60_000)
    }

    running = suspended = 0
    suspendFor = 200_000
    acceptedAt = []
    const expired = await check(before({}), { rollout, version, confirmedAt: 0 })
    expect(expired.promotion).toMatchObject({ passed: false, expiresAt: undefined })
    expect(acceptedAt.at(-1)).toBe(115_000)
  } finally {
    kernel.mockRestore()
    performance.now = clock
    Bun.sleep = sleep
    Date.now = originalNow
  }
})

test("a truncated manifest cannot turn missing next files into a marker-only promotion", async () => {
  const shared = { "chunks/shared.js": hash("shared") }
  const verified = { previous: shared, next: { ...shared, ...statics } }
  const promotion = {
    rollout: "web-aaaaaaaaaaaa-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    version: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    confirmedAt: Date.now() - 301_000,
    manifestHash: hash(JSON.stringify(verified)),
  }
  writeFileSync(join(dist, "previous.json"), JSON.stringify({ active: {} }))
  // This is valid JSON, and the old and new distributions share one listed file.
  // The next-only chunk no longer appears in the table read by the child.
  writeFileSync(join(dist, "assets.json"), JSON.stringify({ previous: shared, next: shared }))
  const child = Bun.spawn(
    [
      process.execPath,
      "scripts/release/checks.ts",
      "bridge",
      dist,
      dist,
      JSON.stringify(promotion),
    ],
    { env: { ...process.env, LUSTER_RELEASE_OBSERVERS: "[]" }, stdout: "pipe" },
  )
  const output = await new Response(child.stdout).text()
  expect(await child.exited).toBe(0)
  expect(JSON.parse(output.trim().replace(/^LUSTER_RELEASE_CHECKS /, ""))).toMatchObject({
    passed: false,
    summary: "bridgeの静的ファイル照合表がビルド時と一致しません。",
  })
})

test("edge verification waits for propagation that needs more than three probes", async () => {
  answer = (path, read) =>
    path === "/" + chunk && read <= 3 ? new Response(null, { status: 404, headers }) : undefined
  expect((await check()).passed).toBe(true)
  expect(reads["/" + chunk]).toBeGreaterThanOrEqual(5)
}, 18_000)

test("edge verification rereads only a public file that arrives a few seconds late", async () => {
  answer = (path, read) => (path === "/favicon.svg" && read <= 3 ? old() : undefined)
  expect((await check()).passed).toBe(true)
  // Once as a sample and once with every file.
  expect(reads["/" + chunk]).toBe(2)
  expect(reads["/favicon.svg"]).toBe(4)
}, 18_000)

test("only files that differ from the previous version are read, and removed ones are gone", async () => {
  const result = await check(before({ "favicon.svg": "old", "gone.png": "gone" }))
  expect(result).toMatchObject({ passed: true, compared: true, served: 3 })
  expect(reads["/favicon.svg"]).toBe(1)
  expect(reads["/gone.png"]).toBe(1)
  expect(reads["/fonts/same.woff2"]).toBeUndefined()
  for (const path of mainPages) expect(reads[path]).toBe(1)
})

test("every file is read when the previous version's files are unknown", async () => {
  expect(await check()).toMatchObject({ passed: true, compared: false })
  for (const path of Object.keys(files)) expect(reads["/" + path]).toBeGreaterThan(0)
})

// Mismatches are reread for two minutes, so these checks run on a faster clock.
test.each([
  ["a changed file is still old", "/favicon.svg", old],
  ["a removed file is still served", "/gone.png", old],
  ["a page loads another build", "/market", () => page("chunks/old.js")],
  ["a page answers with an error", "/profile", () => new Response("", { status: 500, headers })],
])(
  "edge verification fails when %s",
  async (_name, target, reply) => {
    answer = (path) => (path === target ? reply() : undefined)
    const { sleep } = Bun
    const now = performance.now.bind(performance)
    const clock = spyOn(releaseClock, "monotonicMs").mockImplementation(() => now() * 100)
    Bun.sleep = (duration) => sleep(Number(duration) / 100)
    try {
      const result = await check(before({ "favicon.svg": "old", "gone.png": "gone" }))
      expect(result.passed).toBe(false)
      expect(result.rows[0].difference?.failedPaths).toEqual([target])
    } finally {
      clock.mockRestore()
      Bun.sleep = sleep
    }
  },
  18_000,
)
