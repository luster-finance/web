import { expect, test } from "bun:test"

test.each([
  "wrangler.jsonc",
  "wrangler.pr-preview.jsonc",
  "scripts/design-review/wrangler.pack.jsonc",
])("%s enables the shared Worker's fetch redirect mode", async (path) => {
  const config = Bun.JSONC.parse(await Bun.file(new URL(`../${path}`, import.meta.url)).text())
  expect(config).toMatchObject({
    compatibility_flags: expect.arrayContaining(["fetch_redirect_error"]),
  })
})
