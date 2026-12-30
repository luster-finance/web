import { readFileSync } from "node:fs"

import { expect, type Page } from "@playwright/test"

import { validId } from "../src/analytics/events"
import { clusters } from "../src/clusters"

const previewFrame = process.env.FRAME_PREVIEW_URL
if (
  previewFrame &&
  !/^https:\/\/[a-f0-9]{8}-luster-ga4-frame\.yamadaasuma\.workers\.dev$/.test(previewFrame)
)
  throw Error("Expected a fixed dedicated frame preview")
export const frameOrigin = previewFrame ?? "https://luster-frame.invalid"
export const fakeId = "G-ABCDEFGHIJ"
export const offlineTagId = process.env.GA4_OFFLINE_TAG_ID ?? fakeId
if (
  !validId(offlineTagId) ||
  (offlineTagId !== fakeId && (process.env.CI || !process.env.GA4_TAG_FILE))
)
  throw Error("Use an ID-matched local tag file in a non-CI browser fixture")
const markers = [
  "private@example.invalid",
  "walletFixtureSecret",
  "signatureFixtureSecret",
  "campaignFixtureSecret",
  "referrerFixtureSecret",
  "titleFixtureSecret",
  "synthetic_private_marker",
]
// Stand-in for the vendor only. All commands come from the built application's frame bootstrap.
const stub = `const defaults = {};
const send = (name, params) => fetch("https://www.google-analytics.com/g/collect?en=" + name, {
  method: "POST", body: JSON.stringify(params), mode: "no-cors"
});
const receive = ([command, value, params]) => {
  if (command === "set") Object.assign(defaults, value);
  if (command === "js") {
    const domain = defaults.cookie_domain === "none" ? "" : "; Domain=" + location.hostname;
    const expiry = defaults.cookie_expires === 0 ? "" : "; Max-Age=3600";
    document.cookie = "_ga_probe=1; Path=/" + domain + expiry + "; " + (defaults.cookie_flags || "");
    if (defaults.send_page_view !== false) send("page_view", {});
  }
  if (command === "event") send(value, params);
};
window.dataLayer.forEach(receive);
window.dataLayer.push = (...entries) => { entries.forEach(receive); return 0 };`

// These optional Google tag health pings are intentionally denied by the frame CSP.
export function blockedTagDiagnostic(message: string) {
  if (!/content security policy/i.test(message)) return false
  const match = message.match(/https:\/\/www\.googletagmanager\.com\/(?:td|a)\?[^\s'"]+/)
  if (!match) return false
  const url = new URL(match[0])
  const location = url.searchParams.get("dl")
  return (
    (!location || location === new URL(frameOrigin).host + "/analytics/frame") &&
    !markers.some((marker) => url.searchParams.toString().includes(encodeURIComponent(marker)))
  )
}

// Automated browsers set navigator.webdriver, and the app does not measure them. "off" and "missing" look like
// a visitor's browser; "native" keeps the browser's own value.
type Automation = "off" | "missing" | "native"

export async function capture(
  page: Page,
  origin: string,
  id: string | null,
  real = false,
  rpc?: string,
  automation: Automation = "off",
) {
  if (automation !== "native")
    await page.addInitScript(
      (value) => Object.defineProperty(navigator, "webdriver", { configurable: true, value }),
      automation === "off" ? false : undefined,
    )
  let collectRequests = 0
  const names: string[] = [],
    operations: string[] = [],
    tags: string[] = [],
    leaks: string[] = [],
    unexpected: string[] = []
  page.on("console", (message) => {
    if (
      message.type() === "error" &&
      !blockedTagDiagnostic(message.text()) &&
      /content security policy/i.test(message.text()) &&
      /googletagmanager|google-analytics|google\.com/i.test(message.text())
    )
      unexpected.push("Google request blocked by the frame CSP")
  })
  await page.route("**/*", async (route) => {
    const request = route.request(),
      url = new URL(request.url())
    if (rpc && url.origin === rpc && url.hostname === "127.0.0.1") return route.fallback()
    if (url.origin === origin) {
      if (
        id !== null &&
        request.isNavigationRequest() &&
        (["/", "/market", "/profile", "/trade-demo"].includes(url.pathname) ||
          /^\/coins\/\d+$/.test(url.pathname))
      ) {
        const cleanURL = new URL(url.pathname, origin)
        for (const key of ["lang", "signer", "pay", "coin"]) {
          const v = url.searchParams.get(key)
          if (v) cleanURL.searchParams.set(key, v)
        }
        const res = await route.fetch({
          url: cleanURL.href,
          headers: { ...request.headers(), referer: "" },
        })
        const html = await res.text()
        const blank = '<meta name="luster-ga4" content="" data-frame=""/>'
        expect(html).toContain(blank)
        await route.fulfill({
          response: res,
          body: html.replace(
            blank,
            blank.replace(
              'content="" data-frame=""',
              'content="' + id + '" data-frame="' + frameOrigin + '"',
            ),
          ),
        })
      } else await route.fallback()
      return
    }
    const headers = await request.allHeaders()
    const body = request.postData() ?? ""
    const wire = [url.href, JSON.stringify(headers), body]
      .map((v) => {
        try {
          return decodeURIComponent(v)
        } catch {
          return v
        }
      })
      .join(" ")
    leaks.push(...markers.filter((m) => wire.includes(m)))
    // Gacha shows a visitor the network cost, which it reads from the public RPC.
    if (request.url().startsWith(clusters.devnet.rpc)) {
      const { id, method } = request.postDataJSON()
      if (method !== "getMinimumBalanceForRentExemption") unexpected.push(method)
      return route.fulfill({ json: { jsonrpc: "2.0", id, result: 2_610_080 } })
    }
    if (url.origin === frameOrigin) {
      if (headers.referer || headers.cookie?.includes("luster_"))
        leaks.push("app context reached frame")
      if (previewFrame) {
        if (
          url.pathname !== "/analytics/frame" &&
          !/^\/assets\/[a-f0-9]{64}\.js$/.test(url.pathname)
        ) {
          unexpected.push(url.pathname)
          return route.abort()
        }
        return route.continue()
      }
      const doc = url.pathname === "/analytics/frame"
      if (!doc && !url.pathname.startsWith("/_next/static/workers/")) {
        unexpected.push(url.pathname)
        await route.abort()
        return
      }
      const response = await page.request.get(origin + url.pathname, {
        headers: { cookie: "", referer: "" },
      })
      if (doc) {
        await route.fulfill({
          response,
          headers: {
            ...response.headers(),
            "content-security-policy": response
              .headers()
              ["content-security-policy"].replace(
                "frame-ancestors https://testnet.luster.finance",
                "frame-ancestors " + origin,
              ),
          },
          body: (await response.text()).replace(
            'name="analytics-parent" content="https://testnet.luster.finance"',
            'name="analytics-parent" content="' + origin + '"',
          ),
        })
      } else await route.fulfill({ response })
      return
    }
    if (url.hostname === "www.googletagmanager.com" && url.pathname === "/gtag/js") {
      tags.push(url.searchParams.get("id") ?? "")
      if (url.searchParams.get("id") !== id) unexpected.push("wrong tag destination")
      if (headers.referer) leaks.push("tag referer")
      await route.fulfill({
        headers: { "Access-Control-Allow-Origin": "*" },
        contentType: "application/javascript",
        body: real ? readFileSync(process.env.GA4_TAG_FILE!, "utf8") : stub,
      })
    } else if (
      ["www.google-analytics.com", "region1.google-analytics.com"].includes(url.hostname) &&
      url.pathname === "/g/collect"
    ) {
      collectRequests++
      if (headers.referer) leaks.push("collect referer")
      if (real) {
        for (const line of body.split(/\r?\n/)) {
          const params = new URLSearchParams(url.search.slice(1) + "&" + line)
          const name = params.get("en")
          if (name) {
            names.push(name)
            if (params.get("tid") !== id) leaks.push("wrong measurement destination")
            if (params.has("ep.operation"))
              operations.push(
                [name, params.get("ep.operation"), params.get("ep.transaction_mode")].join("/"),
              )
            if (params.get("gcs") !== "G101")
              leaks.push("wrong analytics or advertising consent signal")
          }
          if (
            params.get("dl") &&
            ![
              "https://testnet.luster.finance/",
              "https://testnet.luster.finance/profile",
              "https://testnet.luster.finance/trade-demo",
            ].includes(params.get("dl")!)
          )
            leaks.push("unexpected page location")
        }
      } else {
        names.push(url.searchParams.get("en")!)
        const data = JSON.parse(body)
        if (data.operation)
          operations.push([names.at(-1), data.operation, data.transaction_mode].join("/"))
      }
      await route.fulfill({ status: 204 })
    } else {
      unexpected.push(url.origin)
      await route.abort()
    }
  })
  return {
    names,
    operations,
    tags,
    leaks,
    unexpected,
    get collectRequests() {
      return collectRequests
    },
  }
}
