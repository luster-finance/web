import { defineConfig, devices } from "@playwright/test"

// Local runs serve Vite and use a local validator; BASE_URL points the live suite at a deployed site.
const live = !!process.env.BASE_URL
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
        command: "bun run dev --host 127.0.0.1 --port 5179 --strictPort",
        url: "http://127.0.0.1:5179",
        reuseExistingServer: true,
      },
  projects: [
    {
      name: "desktop-chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 1000 } },
    },
    { name: "mobile-webkit", use: { ...devices["iPhone 14"] } },
  ],
})
