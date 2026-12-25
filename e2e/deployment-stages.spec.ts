import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { extname, join } from "node:path"

import { expect, test } from "@playwright/test"

const rollout = process.env.ROLLOUT_DIR
const contentTypes: Record<string, RegExp> = {
  ".css": /text\/css/,
  ".js": /javascript/,
  ".m4a": /^audio\//,
}
for (const [stage, origin] of [
  ["bridge", process.env.BRIDGE_URL],
  ["next", process.env.NEXT_URL],
] as const) {
  test(`${stage} serves both builds' assets and never renders a page on a static miss`, async ({
    request,
  }) => {
    test.skip(!rollout || !origin, "Set ROLLOUT_DIR, BRIDGE_URL and NEXT_URL for staged Workers")
    for (const extension of ["js", "js.map"]) {
      const response = await request.get(
        new URL(`/_next/static/chunks/LUS119xx.${extension}`, origin).href,
      )
      expect(response.status()).toBe(404)
      expect(response.headers()["cache-control"]).toBe("no-store")
      expect(await response.body()).toHaveLength(0)
    }

    const manifest: { previous: Record<string, string>; next: Record<string, string> } = JSON.parse(
      await readFile(join(rollout!, "assets.json"), "utf8"),
    )
    const entries = Object.entries({ ...manifest.previous, ...manifest.next })
    for (let i = 0; i < entries.length; i += 16) {
      await Promise.all(
        entries.slice(i, i + 16).map(async ([path, hash]) => {
          const response = await request.get(new URL(`/_next/static/${path}`, origin).href)
          expect(response.status(), path).toBe(200)
          expect(response.headers()["content-type"], path).toMatch(contentTypes[extname(path)]!)
          expect(
            createHash("sha256")
              .update(await response.body())
              .digest("hex"),
            path,
          ).toBe(hash)
          await response.dispose()
        }),
      )
    }
  })
}
