import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"

import { cloudflare } from "@cloudflare/vite-plugin"
import vinext from "vinext"
import { defineConfig } from "vite"

// Issued NFTs carry immutable URIs. Serve their original bytes alongside the active catalogue.
execFileSync("tar", [
  "-xzf",
  fileURLToPath(new URL("./assets/published-inventory.tar.gz", import.meta.url)),
  "-C",
  fileURLToPath(new URL("./public", import.meta.url)),
])

export default defineConfig({
  plugins: [vinext(), cloudflare({ viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] } })],
})
