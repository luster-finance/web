import { mkdirSync } from "node:fs"
import { join } from "node:path"

import { chromium, devices, webkit, type BrowserType } from "@playwright/test"

import { productionFrame } from "../../src/analytics/events"
import {
  answeringVersion,
  responseIdentity,
  type BridgeIdentity,
  type StaticFailure,
} from "./observer"
import {
  displayFailure,
  failuresText,
  httpFailure,
  isOwnEdgePath,
  redactDiagnostic,
  scriptFailure,
  type Engine,
  type PageFailure,
} from "./page-failures"
import { ReleaseError, requireCheck } from "./process"

const fullscreen =
  "Permission policy 'Fullscreen' check failed for document with origin 'https://auth.privy.io'."
type PageError = {
  type: "console.error" | "pageerror"
  message: string
  url: string
  /** Logged while the check took a screenshot. */
  capturing?: boolean
}

export function exceptionDetails(error: unknown) {
  return error instanceof Error
    ? { name: redactDiagnostic(error.name), message: redactDiagnostic(error.message) }
    : { name: "Error", message: redactDiagnostic(String(error)) }
}

export function isKnownPageError(engine: Engine, error: PageError, emailEntered: boolean) {
  // A screenshot adds a style to every frame, and WebKit logs that Privy's policy refuses it.
  if (
    engine === "webkit" &&
    error.type === "console.error" &&
    error.capturing &&
    error.message.startsWith("Refused to apply a stylesheet because its hash, its nonce, or")
  )
    return error.url === "about:blank" || error.url.startsWith("https://auth.privy.io/")
  if (
    engine !== "webkit" ||
    error.type !== "console.error" ||
    error.message !== fullscreen ||
    !emailEntered
  )
    return false
  try {
    const { origin, pathname } = new URL(error.url)
    return (
      origin === "https://auth.privy.io" &&
      pathname.startsWith("/cdn-cgi/challenge-platform/") &&
      pathname.endsWith("/main.js")
    )
  } catch {
    return false
  }
}

const googleHost =
  /(?:^|\.)(?:google|google-analytics|googletagmanager|googlesyndication|doubleclick)\.(?:com|net)$/

/** Names what a check must keep off the network, so that it never adds to the real measurements. */
export function measurementRequest(url: URL) {
  if (url.origin === productionFrame) return "frame"
  return googleHost.test(url.hostname) ? "google" : undefined
}

const desktop = { viewport: { width: 1440, height: 1000 }, locale: "en-US" }
const mobileDevice = devices["iPhone 14"]
const mobile = { ...mobileDevice, locale: "en-US" }

export async function checkPages(
  base: string,
  output: string,
  extra: string[],
  bothEngines: boolean,
  {
    signal,
    measurement,
    skipMissing = false,
    bridge,
  }: {
    signal?: AbortSignal
    measurement?: { id: string; frame: string }
    bridge?: BridgeIdentity
    /** Skips an extra page that this version does not have yet. */
    skipMissing?: boolean
  } = {},
) {
  mkdirSync(output, { recursive: true })
  const engines: [Engine, BrowserType][] = bothEngines
    ? [
        ["chromium", chromium],
        ["webkit", webkit],
      ]
    : [["chromium", chromium]]
  const rows = (
    await Promise.all(
      engines.map(async ([engine, type]) => {
        const browser = await type.launch({ timeout: 25_000 }).catch((error: unknown) => ({
          status: "failed" as const,
          exception: exceptionDetails(error),
        }))
        if ("status" in browser) {
          return [
            {
              engine,
              screen: "",
              exception: browser.exception,
              failures: [
                displayFailure(
                  { engine, screen: "", step: "browser" },
                  `ブラウザーを起動できません。 ${browser.exception.message}`,
                ),
              ],
            },
          ]
        }
        const stop = () => void browser.close().catch(() => {})
        signal?.addEventListener("abort", stop, { once: true })
        try {
          signal?.throwIfAborted()
          return await Promise.all(
            (
              [
                ["pc", desktop],
                ["sp", mobile],
              ] as const
            ).map(async ([screen, options]) => {
              const context = await browser.newContext(options)
              const stubbed = { frame: 0, google: 0 }
              try {
                await context.route(
                  (url) => measurementRequest(url) !== undefined,
                  async (route) => {
                    const kind = measurementRequest(new URL(route.request().url()))!
                    stubbed[kind]++
                    // An empty frame loads no tag. Aborting it would log a console error.
                    await route.fulfill(
                      kind === "frame"
                        ? { contentType: "text/html", body: "<!doctype html>" }
                        : { status: 204 },
                    )
                  },
                )
                const page = await context.newPage()
                page.setDefaultTimeout(12_000)
                const rows: {
                  step: string
                  path: string
                  width: number
                  scrollWidth: number
                  bodyLength: number
                }[] = []
                const errors: (PageError & { step: string })[] = []
                const http: {
                  step: string
                  status: number
                  host: string
                  path: string
                  ignored: boolean
                }[] = []
                const failures: PageFailure[] = []
                const staticFailures: StaticFailure[] = []
                const skipped: string[] = []
                let emailEntered = false
                let exception: ReturnType<typeof exceptionDetails> | undefined
                let step = "gacha"
                let capturing = false
                const place = () => ({ engine, screen, step })
                page.on("framenavigated", (frame) => {
                  if (frame === page.mainFrame() && isOwnEdgePath(frame.url(), base))
                    failures.push(displayFailure(place(), "ページが/cdn-cgi/へ移動しました。"))
                })
                page.on("console", (event) => {
                  if (event.type() === "error")
                    errors.push({
                      type: "console.error",
                      message: event.text(),
                      url: event.location().url,
                      step,
                      capturing,
                    })
                })
                page.on("pageerror", (error) =>
                  errors.push({ type: "pageerror", message: error.message, url: "", step }),
                )
                page.on("response", (response) => {
                  if (response.status() < 400) return
                  const url = new URL(response.url())
                  if (url.origin === base && url.pathname.startsWith("/_next/static/")) {
                    const identity = responseIdentity(new Headers(response.headers()))
                    staticFailures.push({
                      path: url.pathname,
                      status: response.status(),
                      observer: `${engine}/${screen}`,
                      colo: identity.colo || undefined,
                      version: answeringVersion(identity, bridge),
                      at: new Date().toISOString(),
                    })
                  }
                  const ignored =
                    isOwnEdgePath(url.href, base) &&
                    !(
                      response.request().isNavigationRequest() &&
                      response.frame() === page.mainFrame()
                    )
                  http.push({
                    step,
                    status: response.status(),
                    host: url.host,
                    path: url.pathname,
                    ignored,
                  })
                  if (!ignored)
                    failures.push(
                      httpFailure(place(), base, {
                        url: url.href,
                        status: response.status(),
                        resource: response.request().resourceType(),
                      }),
                    )
                })
                page.on("requestfailed", (request) => {
                  const url = new URL(request.url())
                  if (url.origin === base && url.pathname.startsWith("/_next/static/"))
                    staticFailures.push({
                      path: url.pathname,
                      status: null,
                      observer: `${engine}/${screen}`,
                      version: "unknown",
                      at: new Date().toISOString(),
                    })
                })
                const visit = async (path: string) => {
                  const response = await page.goto(`${base}${path}?lang=en`, { timeout: 20_000 })
                  requireCheck(response?.ok(), "ページのHTTP応答に失敗しました。")
                }
                const capture = async (name: string) => {
                  capturing = true
                  await page.screenshot({
                    path: join(output, `${engine}-${screen}-${name}.png`),
                    timeout: 8_000,
                  })
                  capturing = false
                }
                const check = async (name: string, path: string, heading?: string) => {
                  step = name
                  await page.waitForURL((url) => url.origin === base && url.pathname === path)
                  if (heading)
                    await page
                      .getByRole("heading", { level: 1, name: heading, exact: true })
                      .waitFor()
                  await page.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => {})
                  const result = await page.evaluate(() => {
                    const text =
                      (
                        document.querySelector("#content") as HTMLElement | null
                      )?.innerText.trim() ?? ""
                    const staticOrigins = [
                      ...document.querySelectorAll<HTMLScriptElement | HTMLLinkElement>(
                        "script[src],link[rel=stylesheet][href]",
                      ),
                    ]
                      .map((node) => new URL("src" in node ? node.src : node.href, location.href))
                      .filter((url) => url.pathname.startsWith("/_next/static/"))
                      .map((url) => url.origin)
                    return {
                      textLength: text.length,
                      errorBody: /Page not found|Creating your wallet/i.test(text),
                      width: innerWidth,
                      scrollWidth: document.documentElement.scrollWidth,
                      sameOrigin:
                        staticOrigins.length > 0 &&
                        staticOrigins.every((origin) => origin === location.origin),
                    }
                  })
                  rows.push({
                    step,
                    path,
                    width: result.width,
                    scrollWidth: result.scrollWidth,
                    bodyLength: result.textLength,
                  })
                  await capture(name)
                  requireCheck(
                    result.sameOrigin &&
                      result.textLength > (heading?.length ?? 20) &&
                      !result.errorBody &&
                      result.width === options.viewport.width &&
                      result.scrollWidth <= result.width &&
                      new URL(page.url()).origin === base,
                    "本文・横幅・originを確認できません。",
                  )
                }
                const nav = async (path: string) => {
                  await page.locator(`#main-navigation a[data-locale-path="${path}"]`).click()
                }
                try {
                  await visit("/")
                  await check("gacha", "/", "Luster Coin Pack")
                  if (measurement) {
                    const tag = page.locator('meta[name="luster-ga4"]')
                    requireCheck(
                      (await tag.getAttribute("content")) === measurement.id &&
                        (await tag.getAttribute("data-frame")) === measurement.frame,
                      "計測の2つの値がメタタグにありません。",
                    )
                  }
                  step = "market"
                  await nav("/market")
                  await check("market", "/market", "Market")
                  step = "coin"
                  await page.locator(".market-catalog a.prize").first().click()
                  await page.waitForURL(
                    (url) => url.origin === base && /^\/coins\/\d+$/.test(url.pathname),
                  )
                  await page.getByRole("heading", { level: 1 }).waitFor()
                  await check("coin", new URL(page.url()).pathname)
                  step = "back"
                  await page.goBack({ timeout: 15_000 })
                  await check("back", "/market", "Market")
                  step = "profile"
                  await nav("/profile")
                  await check("profile", "/profile", "Profile")
                  step = "profile-reload"
                  const reloaded = await page.reload({ timeout: 15_000 })
                  requireCheck(reloaded?.ok(), "再読み込みのHTTP応答に失敗しました。")
                  await check("profile-reload", "/profile", "Profile")
                  if (bothEngines) {
                    for (const [name, path, heading] of [
                      ["market-direct", "/market", "Market"],
                      ["coin-direct", "/coins/10", "Korvia Owl"],
                    ]) {
                      step = name
                      await visit(path)
                      await check(name, path, heading)
                    }
                  }
                  for (const [index, path] of ["/trade-demo", ...extra].entries()) {
                    step = index === 0 ? "trade-demo" : `extra-${index}`
                    if (skipMissing && index > 0) {
                      const found = await context.request.get(`${base}${path}?lang=en`)
                      if (found.status() === 404) {
                        skipped.push(path)
                        continue
                      }
                    }
                    await visit(path)
                    await check(step, path)
                  }
                  step = "login"
                  await visit("/profile")
                  await page.waitForURL((url) => url.origin === base && url.pathname === "/profile")
                  await page
                    .getByRole("button", { name: /^sign in$/i })
                    .first()
                    .click()
                  const modal = page.locator("#privy-modal-content")
                  await modal.waitFor()
                  const email = modal
                    .locator(
                      'input[type="email"], input[autocomplete="email"], input[name="email"]',
                    )
                    .first()
                  await email.fill("release-check@example.invalid")
                  emailEntered = (await email.inputValue()) === "release-check@example.invalid"
                  await page.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => {})
                  await capture("login")
                  requireCheck(
                    emailEntered && new URL(page.url()).origin === base,
                    "ログインのメール入力を確認できません。",
                  )
                } catch (error) {
                  exception = exceptionDetails(error)
                  const reason =
                    error instanceof ReleaseError
                      ? error.message
                      : exception.name === "TimeoutError"
                        ? "画面の応答を待つ上限に達しました。"
                        : `ブラウザー操作に失敗しました。 ${exception.message}`
                  failures.push(displayFailure(place(), reason))
                }
                const diagnostics = errors.map((error) => ({
                  ...error,
                  allowed: isKnownPageError(engine, error, emailEntered),
                  ignored: error.type === "console.error" && isOwnEdgePath(error.url, base),
                }))
                for (const error of diagnostics)
                  if (!error.allowed && !error.ignored)
                    failures.push(scriptFailure({ engine, screen, step: error.step }, base, error))
                return {
                  engine,
                  screen,
                  rows,
                  skipped,
                  exception,
                  failures,
                  staticFailures,
                  emailEntered,
                  stubbed,
                  known: diagnostics.filter(({ allowed }) => allowed).length,
                  http,
                  errors: diagnostics.map((error) => ({
                    ...error,
                    message: redactDiagnostic(error.message),
                    url: redactDiagnostic(error.url),
                  })),
                }
              } finally {
                await context.close()
              }
            }),
          )
        } finally {
          signal?.removeEventListener("abort", stop)
          await browser.close()
        }
      }),
    )
  ).flat()
  const failures = rows.flatMap((row) => row.failures)
  return {
    passed: !failures.length,
    rows,
    failures,
    staticFailures: rows.flatMap((row) => ("staticFailures" in row ? row.staticFailures : [])),
    summary: failures.length ? failuresText(failures) : undefined,
  }
}
