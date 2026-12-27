import { expect, test } from "bun:test"

import { renderLayout } from "./fixtures/layout"

// Preloading both fonts can delay the first paint of pages such as Market by several seconds in macOS WebKit on a slow connection.
// The same delay did not appear in the Linux WebKit used by CI.
test("pages preload Geist and no other font", async () => {
  const fonts = [...(await renderLayout()).matchAll(/<link[^>]*rel="preload"[^>]*>/g)]
    .map(([link]) => link)
    .filter((link) => link.includes('as="font"'))
    .map((link) => /href="([^"]*)"/.exec(link)?.[1])
  expect(fonts).toEqual(["/fonts/Geist-latin.woff2"])
})
