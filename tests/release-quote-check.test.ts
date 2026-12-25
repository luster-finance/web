import { expect, spyOn, test } from "bun:test"

import { quoteCheck } from "../scripts/release/quote-check"
import type { GachaEnv } from "../worker/env"
import { handleApi } from "../worker/index.ts"

const listed = "So11111111111111111111111111111111111111112"
const settler = {
  status: () => Promise.reject(new Error("no settler")),
  reserve: () => Promise.reject(new Error("no settler")),
}

/** Runs the real API of the Worker with what a local version has. */
async function check(vars: GachaEnv, env = vars) {
  const causes = new Set<string>()
  const log = spyOn(console, "warn").mockImplementation((entry: { cause?: string }) => {
    if (entry?.cause) causes.add(entry.cause)
  })
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) => handleApi(request, { ...env, SETTLER: settler }),
  })
  try {
    return await quoteCheck({ url: server.url.origin, causes }, { ...vars })
  } finally {
    await server.stop(true)
    log.mockRestore()
  }
}

test.each([undefined, "compatible", "timed-only"])(
  "a version that takes %p request IDs refuses for its missing RPC setting",
  async (QUOTE_REQUEST_ID) => {
    for (const QUOTE_BUYERS of ["*", `${listed},11111111111111111111111111111112`])
      expect(await check({ QUOTE_BUYERS, QUOTE_REQUEST_ID })).toMatchObject({
        passed: true,
        quote: 503,
        causes: ["rpc-setting"],
      })
    expect(await check({ QUOTE_REQUEST_ID })).toMatchObject({
      passed: true,
      causes: ["buyers-setting"],
    })
  },
)

test("an ID of the wrong length does not pass as a refusal", async () => {
  const QUOTE_BUYERS = "*"
  expect(
    await check({ QUOTE_BUYERS }, { QUOTE_BUYERS, QUOTE_REQUEST_ID: "timed-only" }),
  ).toMatchObject({ passed: false, quote: 409 })
})
