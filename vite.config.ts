import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { fileURLToPath } from "node:url"

import { cloudflare } from "@cloudflare/vite-plugin"
import vinext from "vinext"
import { defineConfig } from "vite"

import { clientErrorMaps } from "./scripts/client-error-build.ts"
import { checkCoinCatalog } from "./scripts/coin-catalog.ts"

// Issued NFTs carry immutable URIs. Serve their original bytes alongside the active catalogue.
execFileSync("tar", [
  "-xzf",
  fileURLToPath(new URL("./assets/published-inventory.tar.gz", import.meta.url)),
  "-C",
  fileURLToPath(new URL("./public", import.meta.url)),
])

const release = randomUUID()
export default defineConfig(({ mode }) => ({
  resolve: {
    alias:
      mode === "pr-preview"
        ? [
            {
              find: /^(?:\.{1,2}\/)+privy(?:\.ts)?$/,
              replacement: fileURLToPath(
                new URL("./scripts/pr-preview/session.ts", import.meta.url),
              ),
            },
            {
              find: /^(?:\.{1,2}\/)+worker\/display-rates$/,
              replacement: fileURLToPath(new URL("./scripts/pr-preview/rates.ts", import.meta.url)),
            },
          ]
        : [],
  },
  define: { "import.meta.env.VITE_CLIENT_ERROR_RELEASE": JSON.stringify(release) },
  environments: {
    client: {
      build: {
        sourcemap: "hidden",
        rolldownOptions: { output: { sourcemapExcludeSources: true } },
      },
    },
  },
  plugins: [
    {
      name: "validate-coin-catalog",
      apply: "build",
      config: () => {
        checkCoinCatalog()
      },
    },
    clientErrorMaps(release),
    vinext(),
    cloudflare({
      configPath: mode === "pr-preview" ? "wrangler.pr-preview.jsonc" : undefined,
      viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] },
    }),
  ],
}))
