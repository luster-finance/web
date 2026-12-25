import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { checkEdge } from "../scripts/release/assets-check"

test("edge verification waits for propagation that needs more than three probes", async () => {
  const dist = mkdtempSync(join(tmpdir(), "luster-release-edge-"))
  const path = "_next/static/chunks/next.js"
  const content = "fixture"
  const hash = Bun.SHA256.hash(content, "hex")
  mkdirSync(join(dist, "client/_next/static/chunks"), { recursive: true })
  writeFileSync(join(dist, "client", path), content)
  let reads = 0
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (new URL(request.url).pathname === "/" + path && ++reads > 3) {
        return new Response(content, {
          headers: { "Content-Type": "text/javascript", "CF-Ray": "fixture-TST" },
        })
      }
      return new Response(null, {
        status: 404,
        headers: { "Cache-Control": "no-store", "CF-Ray": "fixture-TST" },
      })
    },
  })
  try {
    const next = { "chunks/next.js": hash }
    const result = await checkEdge(
      server.url.origin,
      [{ name: "fixture", colo: "TST" }],
      dist,
      { previous: {}, next },
      {},
      "probe",
    )
    expect(result.passed).toBe(true)
    expect(reads).toBeGreaterThanOrEqual(5)
  } finally {
    await server.stop(true)
    rmSync(dist, { recursive: true, force: true })
  }
}, 18_000)

test("edge verification rereads only a public file that arrives a few seconds late", async () => {
  const dist = mkdtempSync(join(tmpdir(), "luster-release-edge-"))
  const chunk = "_next/static/chunks/next.js"
  mkdirSync(join(dist, "client/_next/static/chunks"), { recursive: true })
  writeFileSync(join(dist, "client", chunk), "fixture")
  writeFileSync(join(dist, "client/favicon.svg"), "new")
  const reads: Record<string, number> = {}
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url)
      reads[pathname] = (reads[pathname] ?? 0) + 1
      const headers = { "CF-Ray": "fixture-TST", "Cache-Control": "no-store" }
      if (pathname === "/" + chunk)
        return new Response("fixture", {
          headers: { ...headers, "Content-Type": "text/javascript" },
        })
      if (pathname === "/favicon.svg")
        return new Response(reads[pathname] > 3 ? "new" : "old", { headers })
      return new Response(null, { status: 404, headers })
    },
  })
  try {
    const result = await checkEdge(
      server.url.origin,
      [{ name: "fixture", colo: "TST" }],
      dist,
      { previous: {}, next: { "chunks/next.js": Bun.SHA256.hash("fixture", "hex") } },
      {},
      "probe",
    )
    expect(result.passed).toBe(true)
    // Once as a sample and once with every file.
    expect(reads["/" + chunk]).toBe(2)
    expect(reads["/favicon.svg"]).toBe(4)
  } finally {
    await server.stop(true)
    rmSync(dist, { recursive: true, force: true })
  }
}, 18_000)
