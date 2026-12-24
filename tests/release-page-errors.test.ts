import { expect, test } from "bun:test"

import { isKnownPageError } from "../scripts/release/pages"

const known = {
  type: "console.error" as const,
  message:
    "Permission policy 'Fullscreen' check failed for document with origin 'https://auth.privy.io'.",
  url: "https://auth.privy.io/cdn-cgi/challenge-platform/h/g/main.js?request=example",
}

test("only the precise WebKit challenge error after usable login is allowed", () => {
  expect(isKnownPageError("webkit", known, true)).toBe(true)
  expect(isKnownPageError("chromium", known, true)).toBe(false)
  expect(isKnownPageError("webkit", known, false)).toBe(false)
  expect(isKnownPageError("webkit", { ...known, type: "pageerror" }, true)).toBe(false)
  expect(isKnownPageError("webkit", { ...known, message: known.message + " " }, true)).toBe(false)
  expect(
    isKnownPageError(
      "webkit",
      { ...known, url: known.url.replace("auth.privy.io", "example.org") },
      true,
    ),
  ).toBe(false)
  expect(
    isKnownPageError("webkit", { ...known, url: known.url.replace("/cdn-cgi/", "/other/") }, true),
  ).toBe(false)
  expect(
    isKnownPageError("webkit", { ...known, url: known.url.replace("main.js", "other.js") }, true),
  ).toBe(false)
})
