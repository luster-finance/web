import { defineConfig, devices } from "@playwright/test"

import { readyPath } from "./e2e/fixtures/worker/files.ts"

// The route suite needs built Worker assets. Explicit BASE_URL runs use the supplied server.
const live = !!process.env.BASE_URL
// While a Mac's display sleeps, WebKit trace images hold GPU memory: https://github.com/microsoft/playwright/issues/43066
const webkitTrace =
  process.platform === "darwin" && !process.env.CI
    ? ({ mode: "retain-on-failure", screenshots: false } as const)
    : "retain-on-failure"
export default defineConfig({
  testDir: "e2e",
  outputDir: "test-results",
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 30_000 },
  use: {
    baseURL: process.env.BASE_URL ?? "http://127.0.0.1:5179",
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: live
    ? undefined
    : {
        command: "bun run build && node e2e/serve.ts --port 5179",
        url: `http://127.0.0.1:5179${readyPath}`,
      },
  projects: [
    {
      name: "desktop-chromium",
      use: {
        ...devices["Desktop Chrome"],
        channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL,
        viewport: { width: 1440, height: 1000 },
      },
    },
    {
      name: "desktop-webkit",
      testMatch: [
        "draw-cost.spec.ts",
        "header.spec.ts",
        "index-read-deadline.spec.ts",
        "localized-errors.spec.ts",
        "opening.spec.ts",
        "pack-submission.spec.ts",
        "profile-wallet.spec.ts",
        "response-headers.spec.ts",
        "route-motion.spec.ts",
        "sheet-focus.spec.ts",
        "wallet-reload.spec.ts",
      ],
      use: {
        ...devices["Desktop Safari"],
        viewport: { width: 1440, height: 1000 },
        trace: webkitTrace,
      },
    },
    {
      name: "mobile-chromium",
      testMatch: [
        "card-startup.spec.ts",
        "sort-filter.spec.ts",
        "localized-errors.spec.ts",
        "opening.spec.ts",
        "pack-submission.spec.ts",
        "profile-wallet.spec.ts",
        "response-headers.spec.ts",
        "route-motion.spec.ts",
        "sheet-focus.spec.ts",
      ],
      use: { ...devices["iPhone 14"], defaultBrowserType: "chromium" },
    },
    { name: "mobile-webkit", use: { ...devices["iPhone 14"], trace: webkitTrace } },
  ],
})
