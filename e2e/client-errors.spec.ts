import { expect, test } from "@playwright/test"

// Replay old client assets on the current preview origin, including its current ingest route.
const oldClient = process.env.OLD_CLIENT_URL
const preview = /^https:\/\/[a-f\d]{8}-luster-[\w-]+\.yamadaasuma\.workers\.dev$/
test("report an uncaught error, a rejection and a React boundary through the same Worker", async ({
  page,
  baseURL,
}, testInfo) => {
  test.skip(
    !baseURL || !(preview.test(baseURL) || /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(baseURL)),
    "Synthetic errors run only on local or immutable Luster previews",
  )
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
  await page.goto("/")
  const preferences = page.getByRole("button", { name: "Language and currency" })
  await expect(async () => {
    if ((await preferences.getAttribute("aria-expanded")) !== "true") await preferences.click()
    await expect(preferences).toHaveAttribute("aria-expanded", "true", { timeout: 1000 })
  }).toPass({ timeout: 30000 })
  await preferences.click()
  await expect(preferences).toHaveAttribute("aria-expanded", "false")
  const url = baseURL + "/api/client-errors"
  const receive = () =>
    page.waitForResponse((res) => res.url() === url && res.request().method() === "POST")
  const first = receive()
  await page.evaluate(async () => {
    history.replaceState(null, "", "/?token=synthetic_private_marker")
    await fetch("/api/pay/config?token=synthetic_private_marker")
    await new Promise<void>((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open("GET", "/api/pay/config")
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
  // switcher.tsx calls focus in an effect. React routes this error to vinext's root boundary.
  await page.evaluate(() => {
    HTMLButtonElement.prototype.focus = function (options) {
      if (this.matches("[lang][aria-pressed=true]")) {
        throw new TypeError("synthetic_private_marker")
      }
      return HTMLElement.prototype.focus.call(this, options)
    }
  })
  await preferences.click()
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
    const categories = event.breadcrumbs.map((b: { category: string }) => b.category).join(",")
    expect(categories).toMatch(/ui\.click,.*navigation,fetch,xhr/)
    expect(body).not.toContain("/api/client-errors")
    await testInfo.attach(kind, {
      body: JSON.stringify({ url, event }, null, 2),
      contentType: "application/json",
    })
    console.log(kind, event.event_id, event.release)
  }
  expect(reports).toEqual([url, url, url])
})
