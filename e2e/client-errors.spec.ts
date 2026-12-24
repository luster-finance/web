import { readFileSync } from "node:fs"
import { join } from "node:path"

import { expect, test } from "@playwright/test"

import { capture, offlineTagId } from "./analytics-capture"

// Replay old client assets on the current preview origin, including its current ingest route.
const isolatedPreview = "https://luster-testnet-pr19.yamadaasuma.workers.dev"
const oldClient = process.env.OLD_CLIENT_URL
const preview = /^https:\/\/[a-f\d]{8}-luster-[\w-]+\.yamadaasuma\.workers\.dev$/

test("accept a browser exception on the same origin", async ({ page, baseURL }, testInfo) => {
  test.skip(
    !/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(baseURL ?? ""),
    "Use the locally built Worker for this check",
  )
  await page.route(
    (url) => url.origin !== baseURL || url.pathname.startsWith("/api/v3/"),
    (route) => route.abort(),
  )
  await page.goto("/?lang=en")
  const menu = page.getByRole("button", { name: "Menu", exact: true })
  await expect(async () => {
    if ((await menu.getAttribute("aria-expanded")) !== "true") await menu.click()
    await expect(menu).toHaveAttribute("aria-expanded", "true", { timeout: 1000 })
  }).toPass({ timeout: 30000 })

  const received = page.waitForResponse(
    (response) =>
      response.url() === baseURL + "/api/client-errors" &&
      response.request().method() === "POST" &&
      response.request().postData()?.includes('"type":"URIError"') === true,
  )
  await page.evaluate(() => {
    setTimeout(() => {
      throw new URIError("synthetic browser exception")
    }, 0)
  })
  const response = await received
  const headers = await response.request().allHeaders()
  const intake = { origin: headers.origin ?? null, status: response.status() }
  await testInfo.attach("browser intake", {
    body: JSON.stringify(intake),
    contentType: "application/json",
  })
  console.log(testInfo.project.name, intake)
  expect(intake).toEqual({ origin: baseURL, status: 204 })
})

test("report an uncaught error, a rejection and a React boundary through the same Worker", async ({
  page,
  request,
  baseURL,
}, testInfo) => {
  test.skip(
    !baseURL ||
      !(
        baseURL === isolatedPreview ||
        preview.test(baseURL) ||
        /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(baseURL)
      ),
    "Synthetic errors run only on local or isolated Luster previews",
  )
  const local = /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(baseURL ?? "")
  const explorer = baseURL + "/cdn-cgi/local/explorer/api"
  if (local) {
    const { release, chunks }: { release: string; chunks: string[] } = JSON.parse(
      readFileSync(".wrangler/client-errors/build.json", "utf8"),
    )
    const staging = join(".wrangler/client-errors", release)
    const chunk = chunks.find((name) => {
      const { sources }: { sources: string[] } = JSON.parse(
        readFileSync(join(staging, name + ".map"), "utf8"),
      )
      return sources.some((source) => source.endsWith("/src/i18n/switcher.tsx"))
    })
    if (!chunk) throw new Error("No private map for the preferences component")
    const key = "client-errors/" + release + "/" + chunk + ".map"
    const uploaded = await request.put(
      explorer + "/r2/buckets/luster-client-sourcemaps/objects/" + encodeURIComponent(key),
      {
        data: readFileSync(join(staging, chunk + ".map")),
        headers: { "Content-Type": "application/octet-stream" },
      },
    )
    expect(uploaded.ok()).toBe(true)
  }
  if (oldClient) {
    expect(preview.test(oldClient)).toBe(true)
    await page.route(
      (url) =>
        url.origin === baseURL && (url.pathname === "/" || url.pathname.startsWith("/_next/")),
      async (route) => {
        const target = new URL(route.request().url())
        const response = await route.fetch({ url: oldClient + target.pathname + target.search })
        await route.fulfill({ response })
      },
    )
  }
  const reports: string[] = []
  page.on("request", (req) => {
    if (req.postData()?.includes('"type":"event"')) reports.push(req.url())
  })
  const analytics = oldClient
    ? null
    : await capture(page, baseURL!, offlineTagId, Boolean(process.env.GA4_TAG_FILE))
  await page.goto(oldClient ? "/" : "/?lang=en")
  const trigger = page.getByRole("button", {
    name: oldClient ? "Settings" : "Menu",
    exact: !oldClient,
  })
  const currentLanguage = oldClient
    ? null
    : page.getByRole("menuitem", { name: "日本語", exact: true })
  await expect(async () => {
    if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click()
    await expect(trigger).toHaveAttribute("aria-expanded", "true", { timeout: 1000 })
  }).toPass({ timeout: 30000 })
  if (currentLanguage) {
    await expect(currentLanguage).toBeVisible()
    await expect(currentLanguage).toBeFocused()
  }
  if (analytics)
    await expect.poll(() => analytics.names.filter((n) => n === "page_view")).toEqual(["page_view"])
  await trigger.click()
  await expect(trigger).toHaveAttribute("aria-expanded", "false")
  if (currentLanguage) await expect(currentLanguage).toBeHidden()
  const url = baseURL + "/api/client-errors"
  const receive = () =>
    page.waitForResponse((res) => res.url() === url && res.request().method() === "POST")
  const first = receive()
  await page.evaluate(async () => {
    history.replaceState(null, "", "/?token=synthetic_private_marker")
    await fetch("/api/gacha/status?token=synthetic_private_marker")
    await new Promise<void>((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open("GET", "/api/gacha/status")
      xhr.onload = () => resolve()
      xhr.onerror = reject
      xhr.send()
    })
    setTimeout(() => {
      void Promise.reject(new RangeError("synthetic_private_marker"))
    }, 0)
  })
  const rejected = await first
  expect(rejected.status()).toBe(204)
  const uncaughtReport = receive()
  await page.evaluate(() => {
    setTimeout(() => {
      throw new SyntaxError("synthetic_private_marker")
    }, 0)
  })
  const uncaught = await uncaughtReport
  expect(uncaught.status()).toBe(204)
  const second = receive()
  // Opening the menu focuses the first available language in a React effect.
  await page.evaluate(
    (current) => {
      HTMLButtonElement.prototype.focus = function (options) {
        if (this.matches(current)) {
          throw new TypeError("synthetic_private_marker")
        }
        return HTMLElement.prototype.focus.call(this, options)
      }
    },
    oldClient ? "[lang][aria-pressed=true]" : ".menu-languages button[lang=ja]",
  )
  await trigger.click()
  const caught = await second
  expect(caught.status()).toBe(204)
  for (const [response, kind] of [
    [rejected, "RangeError"],
    [uncaught, "SyntaxError"],
    [caught, "TypeError"],
  ] as const) {
    const body = response.request().postData() ?? ""
    expect(body).not.toContain("synthetic_private_marker")
    const [header, , payload] = body.split("\n")
    const event = JSON.parse(payload)
    expect(event.event_id).toBe(JSON.parse(header).event_id)
    expect(event.exception.values[0].type).toBe(kind)
    expect(event.breadcrumbs.length).toBeLessThanOrEqual(30)
    const operations = event.breadcrumbs
      .map((b: { category: string; data?: { url?: string } }) =>
        b.category === "fetch" || b.category === "xhr"
          ? b.category + ":" + b.data?.url
          : b.category,
      )
      .join(",")
    expect(operations).toMatch(
      /ui\.click,.*navigation,.*fetch:\/api\/gacha\/status,.*xhr:\/api\/gacha\/status/,
    )
    if (kind === "TypeError" && !oldClient) {
      const frame = event.exception.values[0].stacktrace.frames.findLast(
        (f: { filename: string }) => f.filename.startsWith("/_next/static/chunks/"),
      )
      const script = await request.get(url.replace("/api/client-errors", frame.filename))
      expect(script.status()).toBe(200)
      expect(await script.text()).not.toMatch(/\/\/[#@] sourceMappingURL=/)
      expect((await request.get(script.url() + ".map")).status()).toBe(404)
      if (local) {
        const lines = readFileSync("src/i18n/switcher.tsx", "utf8").split("\n")
        const start = lines.findIndex((text) => text.startsWith("function focusRow("))
        const line = lines.findIndex(
          (text, index) => index > start && text.trimStart().startsWith("row.focus("),
        )
        expect(start).toBeGreaterThanOrEqual(0)
        expect(line).toBeGreaterThanOrEqual(0)
        await expect
          .poll(async () => {
            const response = await request.post(explorer + "/local/observability/query", {
              data: {
                sql: "SELECT message FROM logs WHERE json_valid(message) AND json_extract(message, '$[0].event_id') = ? LIMIT 1",
                params: [event.event_id],
              },
            })
            expect(response.ok()).toBe(true)
            const { result } = await response.json()
            return JSON.parse(result.rows[0]?.[0] ?? "[]")[0]
          })
          .toMatchObject({
            message: "client-error",
            event_id: event.event_id,
            release: event.release,
            mechanism: "react.error_boundary",
            breadcrumbs: event.breadcrumbs,
            frames: expect.arrayContaining([
              expect.objectContaining({
                ...frame,
                original: {
                  file: "src/i18n/switcher.tsx",
                  line: line + 1,
                  column: lines[line].indexOf("focus") + 1,
                },
              }),
            ]),
          })
      }
    }
    expect(body).not.toContain("/api/client-errors")
    expect(body).not.toMatch(/google-analytics|googletagmanager|luster-frame/)
    expect(body).not.toContain(offlineTagId)
    await testInfo.attach(kind, {
      body: JSON.stringify({ url, event }, null, 2),
      contentType: "application/json",
    })
    console.log(kind, event.event_id, event.release)
  }
  if (analytics) expect([...analytics.leaks, ...analytics.unexpected]).toEqual([])
  expect(reports).toEqual([url, url, url])
})
