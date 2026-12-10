import { mkdirSync, readdirSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"

import type { Plugin } from "vite"

import { chunkPath } from "../src/client-errors/event.ts"

export function clientErrorMaps(release: string): Plugin {
  return {
    name: "private-client-error-maps",
    apply: "build",
    applyToEnvironment: (environment) => environment.name === "client",
    enforce: "post",
    generateBundle: {
      // Vite adjusts positions when its import-analysis hook prepends preload dependencies.
      order: "post",
      handler(_options, bundle) {
        const staging = resolve(".wrangler/client-errors", release)
        const chunks: string[] = []
        for (const [filename, output] of Object.entries(bundle)) {
          if (!filename.endsWith(".map")) continue
          const chunk = filename.slice(0, -4)
          if (
            output.type !== "asset" ||
            !chunkPath.test("/" + chunk) ||
            bundle[chunk]?.type !== "chunk"
          )
            throw Error("Unexpected client map: " + filename)
          const target = join(staging, filename)
          mkdirSync(dirname(target), { recursive: true })
          writeFileSync(target, output.source)
          delete bundle[filename]
          chunks.push(chunk)
        }
        if (!chunks.length) throw Error("No browser maps generated")
        writeFileSync(
          resolve(".wrangler/client-errors/build.json"),
          JSON.stringify({ release, chunks }),
        )
      },
    },
    writeBundle({ dir }) {
      if (
        !dir ||
        readdirSync(dir, { recursive: true, encoding: "utf8" }).some((path) =>
          path.endsWith(".map"),
        )
      )
        throw Error("Client output must be free of source maps")
    },
  }
}
