import { defineConfig, devices } from "@playwright/test"
export default defineConfig({
  testDir: ".",
  outputDir: process.env.OUT,
  workers: 1,
  timeout: 90_000,
  use: { ...devices["Desktop Safari"], trace: "on" },
})
