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
