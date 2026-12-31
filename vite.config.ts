import { randomUUID } from "node:crypto"
import { fileURLToPath } from "node:url"

import { cloudflare } from "@cloudflare/vite-plugin"
import vinext from "vinext"
import { defineConfig } from "vite"

import { clientErrorMaps } from "./scripts/client-error-build.ts"
import { localIndex } from "./scripts/local-index.ts"
import { vinextRouteCommit } from "./scripts/vinext-route-commit.ts"

const release = randomUUID()
// Both review builds show the purchase with sample data and a simulated wallet.
const samplePurchases = {
  find: /^(?:\.{1,2}\/)+purchase-source$/,
  replacement: fileURLToPath(new URL("./scripts/pr-preview/purchase-source.ts", import.meta.url)),
}
function workerPlugins(mode: string, building: boolean) {
  let publicTestnetCrons: readonly string[] = []
  return [
    cloudflare({
      configPath: mode === "pr-preview" ? "wrangler.pr-preview.jsonc" : undefined,
      viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] },
      config(config) {
        if (
          building &&
          mode === "production" &&
          config.name === "luster-testnet" &&
          config.workers_dev === false &&
          config.preview_urls === false
        )
          publicTestnetCrons = config.triggers.crons ?? []
        return {}
      },
    }),
    {
      name: "public-testnet-crons",
      configEnvironment(name: string) {
        if (name === "rsc")
          return { define: { PUBLIC_TESTNET_CRONS: JSON.stringify(publicTestnetCrons) } }
      },
    },
  ]
}

export default defineConfig(({ command, mode }) => ({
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
            {
              find: "./pack-opening/opening",
              replacement: fileURLToPath(
                new URL("./scripts/pr-preview/pack-opening.ts", import.meta.url),
              ),
            },
            samplePurchases,
          ]
        : mode === "design-review"
          ? [
              {
                find: /^(?:\.{1,2}\/)+privy(?:\.ts)?$/,
                replacement: fileURLToPath(
                  new URL("./scripts/design-review/session.ts", import.meta.url),
                ),
              },
              samplePurchases,
            ]
          : mode === "wallet-reload"
            ? ["solana", "auth"].map((name) => ({
                find:
                  name === "solana" ? /^@privy-io\/react-auth\/solana$/ : /^@privy-io\/react-auth$/,
                replacement: fileURLToPath(
                  new URL(`./e2e/fixtures/wallet-reload/${name}.ts`, import.meta.url),
                ),
              }))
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
    localIndex(),
    clientErrorMaps(release),
    vinextRouteCommit(),
    vinext({ react: { compiler: true } }),
    ...workerPlugins(mode, command === "build"),
  ],
}))
