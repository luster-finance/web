import { expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { checkInventory } from "../scripts/release/assets-check"

test("inventory requires unique paths, the expected counts, and matching MIME types", async () => {
  const root = mkdtempSync(join(tmpdir(), "luster-release-inventory-"))
  const table = join(root, "inventory.sha256")
  const bytes = "fixture"
  const hash = Bun.SHA256.hash(bytes, "hex")
  const entries = ["", "v3/"].flatMap((dir) => [
    ...Array.from({ length: 101 }, (_, i) => `${hash}  ${dir}${i}.json`),
    ...Array.from({ length: 11 }, (_, i) => `${hash}  ${dir}${i}.webp`),
  ])
  let wrongMime = false
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname
      const mime = path.endsWith(".webp") ? "image/webp" : "application/json"
      return new Response(bytes, {
        headers: {
          "Content-Type": wrongMime && path === "/inventory/3.webp" ? "text/plain" : mime,
        },
      })
    },
  })
  const save = (lines: string[]) => writeFileSync(table, lines.join("\n") + "\n")
  try {
    save(entries)
    expect(await checkInventory(server.url.origin, table)).toMatchObject({ passed: true })
    wrongMime = true
    expect(await checkInventory(server.url.origin, table)).toMatchObject({
      passed: false,
      failedPaths: ["/inventory/3.webp"],
    })
    save([...entries.slice(0, -1), entries.at(-2)!])
    expect(
      await checkInventory(server.url.origin, table).catch((error: unknown) => error),
    ).toMatchObject({
      message: expect.stringContaining("重複"),
    })
    save(entries.slice(0, -1))
    expect(
      await checkInventory(server.url.origin, table).catch((error: unknown) => error),
    ).toMatchObject({
      message: expect.stringContaining("112件"),
    })
  } finally {
    await server.stop(true)
    rmSync(root, { recursive: true, force: true })
  }
})
