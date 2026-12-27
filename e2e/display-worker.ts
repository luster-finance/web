import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createTestHarness, type TestHarness } from "wrangler"

import { closeWorker, copyWorker } from "./fixtures/worker/files.ts"
import { checkOutside, test as base } from "./test"

// Run the built Worker with a deterministic country and upstream. The production bundle and its
// payment/config handlers are the same ones served by the route tests.
export const displayTest = base.extend<{
  fxAvailable: boolean
  emptyIndex: boolean
  displayTarget: { url: string; harness?: TestHarness }
  displayURL: string
}>({
  fxAvailable: [true, { option: true }],
  emptyIndex: [false, { option: true }],
  displayURL: async ({ displayTarget }, use) => use(displayTarget.url),
  displayTarget: async ({ fxAvailable, emptyIndex }, use, { title }) => {
    if (process.env.DEMO_PREVIEW_URL && !emptyIndex && fxAvailable) {
      await use({ url: process.env.DEMO_PREVIEW_URL })
      return
    }
    const dir = await mkdtemp(join(tmpdir(), "luster-display-"))
    const configPath = join(dir, "wrangler.json")
    const server = createTestHarness({ workers: [{ configPath }] })
    try {
      await closeWorker(dir, await copyWorker(dir), { fxAvailable, emptyIndex })
      const { url } = await server.listen()
      await server.getWorker().applyD1Migrations("INDEX_DB")
      await use({ url: url.origin, harness: server })
      await checkOutside(url.origin, `during "${title}"`)
    } finally {
      await server.close()
      await rm(dir, { recursive: true, force: true })
    }
  },
})
