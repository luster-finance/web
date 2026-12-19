import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"

import type { Plugin } from "vite"

const script = fileURLToPath(new URL("./prepare-index.ts", import.meta.url))

/** Prepares the local D1 the same way a deploy prepares the remote one, before the Worker starts. */
export function localIndex(): Plugin {
  const prepare = () => {
    execFileSync(
      "bun",
      [script, "--local"],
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
