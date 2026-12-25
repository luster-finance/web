import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const script = join(import.meta.dir, "../scripts/check-public-build.ts")

function check(client: string) {
  const root = mkdtempSync(join(tmpdir(), "public-build-"))
  try {
    for (const [side, text] of Object.entries({ server: "export {}", client })) {
      mkdirSync(join(root, "dist", side), { recursive: true })
      writeFileSync(join(root, "dist", side, "index.js"), text)
    }
    const { exitCode, stderr } = Bun.spawnSync([process.execPath, script], { cwd: root })
    return { exitCode, stderr: stderr.toString() }
  } finally {
    rmSync(root, { recursive: true })
  }
}

test("a build without review code passes", () => {
  expect(check("console.log('Luster')")).toEqual({ exitCode: 0, stderr: "" })
})

for (const [marker, source] of [
  ["fanfare-review", "scripts/design-review/fanfare.ts"],
  ["fanfare-gate", "scripts/design-review/fanfare.ts"],
  ["fanfare-bar", "scripts/design-review/fanfare.ts"],
  ["draw-proof", "scripts/pr-preview/purchase-source.ts"],
  ["privy:wallet-reload-fixture", "e2e/fixtures/wallet-reload/auth.ts"],
] as const)
  test(`a build with ${marker} fails`, () => {
    // The marker must stay in the code that it gives away.
    expect(readFileSync(join(import.meta.dir, "..", source), "utf8")).toContain(`"${marker}"`)
    const { exitCode, stderr } = check(`x("${marker}")`)
    expect(exitCode).toBe(1)
    expect(stderr).toContain(`reviewMarker "${marker}" found in`)
  })
