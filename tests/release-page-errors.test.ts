import { expect, test } from "bun:test"

import {
  displayFailure,
  httpFailure,
  isOwnEdgePath,
  judgeFailures,
  mergeFailures,
  redactDiagnostic,
  scriptFailure,
} from "../scripts/release/page-failures"
import { isKnownPageError, measurementRequest } from "../scripts/release/pages"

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

test("Privy's frame may refuse a style only while a screenshot adds one", () => {
  const refused = {
    type: "console.error" as const,
    message:
      "Refused to apply a stylesheet because its hash, its nonce, or 'unsafe-inline' does not appear in the style-src directive of the Content Security Policy.",
    url: "https://auth.privy.io/apps/example/embedded-wallets",
    capturing: true,
  }
  expect(isKnownPageError("webkit", refused, false)).toBe(true)
  expect(isKnownPageError("webkit", { ...refused, url: "about:blank" }, false)).toBe(true)
  expect(isKnownPageError("webkit", { ...refused, capturing: false }, true)).toBe(false)
  expect(isKnownPageError("webkit", { ...refused, url: `${base}/market` }, true)).toBe(false)
  expect(isKnownPageError("webkit", { ...refused, message: "Refused" }, true)).toBe(false)
  expect(isKnownPageError("chromium", refused, true)).toBe(false)
})

test("diagnostics retain the message and source path but omit URL credentials in queries and fragments", () => {
  expect(
    redactDiagnostic(
      `GET https://user:password@example.invalid/a?private=42#key failed for <iframe src="/b?private=55">`,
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

const base = "https://testnet.luster.finance"
const place = { engine: "chromium", screen: "pc", step: "market" } as const
const load = "Failed to load resource: the server responded with a status of 404 ()"
const request = (url: string, resource = "image", status = 404) =>
  httpFailure(place, base, { url, status, resource })
const script = (message: string, url = `${base}/_next/static/chunks/AbCd1234.js`) =>
  scriptFailure(place, base, { type: "console.error", message, url })

test("only the site's own /cdn-cgi/ requests are Cloudflare's", () => {
  expect(isOwnEdgePath(`${base}/cdn-cgi/rum?`, base)).toBe(true)
  for (const url of [
    "https://auth.privy.io/cdn-cgi/rum",
    "https://example.org/cdn-cgi/rum",
    `${base}/other/cdn-cgi/rum`,
    `${base}/cdn-cginx/rum`,
    "",
  ])
    expect(isOwnEdgePath(url, base)).toBe(false)
})

test.each([
  ["a missing image", request(`${base}/inventory/3.webp`), false],
  ["a missing image's console error", script(load, `${base}/inventory/3.webp`), false],
  ["another console error", script("Hydration mismatch"), false],
  [
    "a page error",
    scriptFailure(place, base, { type: "pageerror", message: "x is not a function", url: "" }),
    false,
  ],
  ["a page problem", displayFailure(place, "本文を確認できません。"), true],
  ["a missing build file", request(`${base}/_next/static/chunks/AbCd1234.js`, "script"), true],
  ["a failed purchase request", request(`${base}/api/gacha/quote`, "fetch", 500), true],
  ["its console error", script(load, `${base}/api/gacha/quote`), true],
  ["a sign-in request", request("https://auth.privy.io/api/v1/apps", "fetch", 500), true],
  ["another site's /cdn-cgi/", request("https://auth.privy.io/cdn-cgi/rum", "xhr"), true],
  ["an unknown request", request("https://rpc.example.invalid/", "fetch", 500), true],
  ["a request without a response", script(load, "https://rpc.example.invalid/"), true],
  ["a message about the API", script("POST /api/gacha/quote failed"), true],
])("%s is always undone: %s", (_name, failure, mustRestore) => {
  expect(failure.mustRestore).toBe(mustRestore)
})

test("a failure is the previous version's only when every part is the same", () => {
  const seen = mergeFailures([[request(`${base}/inventory/3.webp`)], []])
  expect(seen).toMatchObject([{ seen: 1 }])
  const judge = (failure: ReturnType<typeof request>) => judgeFailures([failure], seen)
  // The coin number and the hash of a build file change without the failure being new.
  expect(judge(request(`${base}/inventory/12.webp`))).toMatchObject({
    existing: [{ seen: 1 }],
    blocking: [],
  })
  const same = request(`${base}/inventory/3.webp`)
  for (const change of [
    { engine: "webkit" as const },
    { screen: "sp" },
    { step: "coin" },
    { kind: "pageerror" as const },
    { target: "example.org/inventory/[n].webp" },
    { message: "HTTP 500" },
  ])
    expect(judge({ ...same, ...change }).blocking).toHaveLength(1)
  expect(script("Broken /_next/static/chunks/AbCd1234.js:1").message).toBe(
    script("Broken /_next/static/chunks/Zz_9-x12.js:1").message,
  )
})

test("more of the same failure than either check of the previous version showed is new", () => {
  const images = (count: number) =>
    Array.from({ length: count }, (_, index) => request(`${base}/inventory/${index}.webp`))
  const one = mergeFailures([images(1), images(1)])
  expect(judgeFailures(images(222), one)).toMatchObject({
    existing: [],
    blocking: [{ count: 222, before: 1 }],
  })
  expect(judgeFailures(images(1), one)).toMatchObject({
    existing: [{ count: 1, before: 1, seen: 2 }],
    blocking: [],
  })
  // The higher count of the two checks is the limit.
  const uneven = mergeFailures([images(3), images(1)])
  expect(uneven).toMatchObject([{ count: 3, seen: 2 }])
  expect(judgeFailures(images(3), uneven).blocking).toEqual([])
  expect(judgeFailures(images(4), uneven).blocking).toHaveLength(1)
})

test("a failure that must be undone counts even if the previous version had it", () => {
  const failure = displayFailure(place, "本文を確認できません。")
  expect(judgeFailures([failure], mergeFailures([[failure], [failure]]))).toMatchObject({
    existing: [],
    blocking: [failure],
  })
})
