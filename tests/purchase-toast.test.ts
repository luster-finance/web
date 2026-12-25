import { expect, test } from "bun:test"
import { fileURLToPath } from "node:url"

test("the purchase notice answers every press and offers no retry away from Gacha", async () => {
  // Keep browser-module mocks out of the rest of the unit suite.
  const run = Bun.spawn(
    [
      process.execPath,
      "test",
      fileURLToPath(new URL("./fixtures/purchase-toast.ts", import.meta.url)),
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
