import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { checkEdge, mainPages } from "../scripts/release/assets-check"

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
const check = (previous?: Record<string, string>) =>
  checkEdge(server.url.origin, [{ name: "fixture", colo: "TST" }], {
    dist,
    before: previous,
    manifest: { previous: {}, next: statics },
    previousActive: {},
    pages: mainPages,
    pageStatic: statics,
    probeID: "probe",
  })
const old = () => new Response("old", { headers })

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
    performance.now = () => now() * 100
    Bun.sleep = (duration) => sleep(Number(duration) / 100)
    try {
      const result = await check(before({ "favicon.svg": "old", "gone.png": "gone" }))
      expect(result.passed).toBe(false)
      expect(result.rows[0].difference?.failedPaths).toEqual([target])
    } finally {
      performance.now = now
      Bun.sleep = sleep
    }
  },
  18_000,
)
