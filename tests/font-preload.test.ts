import { expect, test } from "bun:test"

import { renderLayout } from "./fixtures/layout"

// With two preloaded fonts, WebKit on macOS keeps the previous page on a slow connection until everything has loaded.
// WebKit on Linux, which CI runs, does not wait.
test("pages preload Geist and no other font", async () => {
  const fonts = [...(await renderLayout()).matchAll(/<link[^>]*rel="preload"[^>]*>/g)]
    .map(([link]) => link)
    .filter((link) => link.includes('as="font"'))
    .map((link) => /href="([^"]*)"/.exec(link)?.[1])
  expect(fonts).toEqual(["/fonts/Geist-latin.woff2"])
})
