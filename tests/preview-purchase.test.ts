import { expect, test } from "bun:test"
import { fileURLToPath } from "node:url"

test("the preview shows a purchase with and without the wallet's approval", async () => {
  // Keep browser-module mocks out of the rest of the unit suite.
  const run = Bun.spawn(
    [
      process.execPath,
      "test",
      fileURLToPath(new URL("./fixtures/preview-purchase.ts", import.meta.url)),
    ],
    { stdout: "pipe", stderr: "pipe" },
  )
  const [code, stdout, stderr] = await Promise.all([
    run.exited,
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
  ])
  expect(code, stdout + stderr).toBe(0)
})
