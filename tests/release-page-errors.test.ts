import { expect, test } from "bun:test"

import { isKnownPageError, measurementRequest, redactDiagnostic } from "../scripts/release/pages"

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

test("diagnostics retain the message and source path but omit URL credentials in queries and fragments", () => {
  expect(
    redactDiagnostic(
      `GET https://example.invalid/a?private=42#key failed for <iframe src="/b?private=55">`,
    ),
  ).toBe(`GET https://example.invalid/a failed for <iframe src="/b">`)
})

test.each([
  ["https://luster-ga4-frame.yamadaasuma.workers.dev/analytics/frame", "frame"],
  ["https://www.googletagmanager.com/gtag/js?id=G-ABCDEFGHIJ", "google"],
  ["https://region1.google-analytics.com/g/collect", "google"],
  ["https://stats.g.doubleclick.net/g/collect", "google"],
  ["https://www.google.com/g/collect", "google"],
  ["https://testnet.luster.finance/market", undefined],
  ["https://auth.privy.io/api/v1/apps", undefined],
  ["https://notgoogle.com/", undefined],
])("page checks keep %s off the network as %s", (url, kind) => {
  expect(measurementRequest(new URL(url))).toBe(kind)
})
