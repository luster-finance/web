import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"

import type { Plugin } from "vite"

const wrangler = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url))

/** Prepares the local D1 with the same migrations a deploy applies, before the Worker starts. */
export function localIndex(): Plugin {
  const prepare = () => {
    execFileSync(
      process.execPath,
      [wrangler, "d1", "migrations", "apply", "INDEX_DB", "--local"],
      // No terminal, so Wrangler takes its default answer. A failure prints its reason and stops the server.
      {
        cwd: fileURLToPath(new URL("..", import.meta.url)),
        stdio: ["ignore", "ignore", "inherit"],
      },
    )
  }
  return {
    name: "luster:local-index",
    configureServer: prepare,
    configurePreviewServer: prepare,
  }
}
