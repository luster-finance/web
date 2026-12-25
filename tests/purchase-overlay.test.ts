import { expect, test } from "bun:test"
import { fileURLToPath } from "node:url"

test("the purchase overlay keeps one purchase and reports its outcome", async () => {
  // The fixture replaces browser modules. Isolate its mocks from tests of those modules.
  const run = Bun.spawn(
    [
      process.execPath,
      "test",
      fileURLToPath(new URL("./fixtures/purchase-overlay.ts", import.meta.url)),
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
