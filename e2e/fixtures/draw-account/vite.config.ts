import { fileURLToPath } from "node:url"

import { defineConfig } from "vite"

import config from "../../../vite.config"

export default defineConfig((env) => ({
  ...config(env),
  resolve: {
    alias: {
      "./privy-provider": fileURLToPath(new URL("./provider.ts", import.meta.url)),
    },
  },
}))
