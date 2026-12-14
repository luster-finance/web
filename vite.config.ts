import { randomUUID } from "node:crypto"
import { fileURLToPath } from "node:url"

import { cloudflare } from "@cloudflare/vite-plugin"
import vinext from "vinext"
import { defineConfig } from "vite"

import { clientErrorMaps } from "./scripts/client-error-build.ts"
import { vinextRouteCommit } from "./scripts/vinext-route-commit.ts"

const release = randomUUID()
export default defineConfig(({ mode }) => ({
  resolve: {
    alias:
      mode === "design-review"
        ? [
            {
              find: /^(?:\.{1,2}\/)+privy(?:\.ts)?$/,
              replacement: fileURLToPath(
                new URL("./scripts/design-review/session.ts", import.meta.url),
              ),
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
    clientErrorMaps(release),
    vinextRouteCommit(),
    vinext({ react: { compiler: true } }),
    cloudflare({ viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] } }),
  ],
}))
