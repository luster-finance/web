import { createServer } from "node:http"

import { expect, test, type Page } from "@playwright/test"

import { metadataFor } from "../src/routes"
import { capture, fakeId, frameOrigin } from "./analytics-capture"

const pages = ["/", "/market", "/profile", "/coins/10", "/trade-demo", "/not-a-page"]

function consoleErrors(page: Page) {
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text())
  })
  return errors
}

test("pages, images, JSON and the analytics frame send their response headers", async ({
  request,
}) => {
  for (const path of pages) {
    const response = await request.get(path)
    expect(response.status(), path).toBe(path === "/not-a-page" ? 404 : 200)
    expect(response.headers()["content-type"], path).toContain("text/html")
    expect.soft(response.headers(), path).toMatchObject({
      "content-security-policy": "frame-ancestors 'none'",
      "x-content-type-options": "nosniff",
      "referrer-policy": "strict-origin-when-cross-origin",
      "permissions-policy": "camera=(), microphone=(), geolocation=()",
    })
    expect(response.headers()["strict-transport-security"], path).toBeUndefined()
  }
  const head = await request.head("/market?lang=en")
  expect(head.status()).toBe(200)
  expect.soft(head.headers()["content-security-policy"]).toBe("frame-ancestors 'none'")
  const image = await request.get("/gacha/pack.webp")
  expect(image.ok()).toBe(true)
  expect(image.headers()["content-type"]).toContain("image/webp")
  expect(image.headers()["content-security-policy"]).toBeUndefined()
  expect.soft(image.headers()["x-content-type-options"]).toBe("nosniff")
  const api = await request.get("/api/v3/inventory?limit=0")
  expect(api.status()).toBe(400)
  expect(api.headers()["content-type"]).toContain("application/json")
  expect(api.headers()["content-security-policy"]).toBeUndefined()
  expect.soft(api.headers()["x-content-type-options"]).toBe("nosniff")
  const analytics = await request.get("/analytics/frame")
  expect(analytics.ok()).toBe(true)
  expect(analytics.headers()).toMatchObject({
    "content-security-policy": [
      "default-src 'none'",
      "base-uri 'none'",
      "frame-ancestors https://testnet.luster.finance",
      "form-action 'none'",
      "script-src 'self' https://www.googletagmanager.com",
      "connect-src https://www.google-analytics.com https://region1.google-analytics.com",
      "img-src https://www.google-analytics.com https://region1.google-analytics.com",
    ].join("; "),
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "x-robots-tag": "noindex, nofollow",
  })
  expect(analytics.headers()["permissions-policy"]).toBeUndefined()
  expect(analytics.headers()["strict-transport-security"]).toBeUndefined()
})

test("an unknown address answers 404 with its own title, description and share card", async ({
  request,
}) => {
  const response = await request.get("/not-a-page")
  expect(response.status()).toBe(404)
  const head = (await response.text()).split("</head>")[0]!
  const titles = [...head.matchAll(/<title>([^<]*)<\/title>/g)].map((match) => match[1])
  const tags = [...head.matchAll(/<meta (?:name|property)="([^"]+)" content="([^"]*)"/g)]
  const { title, description, openGraph, twitter } = metadataFor(null)
  const [image] = openGraph.images
  expect(titles).toEqual([title])
  expect(Object.fromEntries(tags.map((match) => [match[1], match[2]]))).toMatchObject({
    description,
    "og:title": openGraph.title,
    "og:description": openGraph.description,
    "og:url": openGraph.url,
    "og:type": openGraph.type,
    "og:image": image!.url,
    "og:image:width": String(image!.width),
    "og:image:height": String(image!.height),
    "og:image:alt": image!.alt,
    "twitter:card": twitter.card,
    "twitter:title": twitter.title,
    "twitter:description": twitter.description,
    "twitter:image": twitter.images[0],
  })
})

test("Privy accepts input from the signed-out draw panel", async ({ page }) => {
  const errors = consoleErrors(page)
  await page.route("https://luster.finance/brand/avatar-ink-400.png", (route) =>
    route.fulfill({ path: "public/brand/apple-touch-icon.png" }),
  )
  // The SDK renders the email form in the page. The wallet service gets a fixture here.
  await page.route(/^https:\/\/auth\.privy\.io\/apps\/[^/]+\/embedded-wallets(?:\?.*)?$/, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>Wallet fixture</title>",
    }),
  )
  await page.route("https://auth.privy.io/api/v1/analytics_events", (route) =>
    route.fulfill({ json: {} }),
  )
  await page.goto("/?lang=en")
  await page.locator("#m-action").getByRole("button", { name: "Draw now" }).click()
  const email = page.locator('#privy-modal-content input[type="email"]')
  await expect(email).toBeVisible()
  await email.pressSequentially("fixture@example.invalid")
  await expect(email).toHaveValue("fixture@example.invalid")
  expect(errors).toEqual([])
})

test("the draw page applies its frame policy in a browser", async ({ page, baseURL }) => {
  const url = new URL("/?lang=en", baseURL).href
  const fixture = createServer((_request, response) =>
    response
      .writeHead(200, { "Content-Type": "text/html" })
      .end(`<title>Frame policy test</title><iframe title="Draw" src="${url}"></iframe>`),
  )
  await new Promise<void>((resolve, reject) =>
    fixture.once("error", reject).listen(0, "127.0.0.1", resolve),
  )
  try {
    const address = fixture.address()
    if (!address || typeof address === "string") throw new Error("Expected a loopback port")
    const loading = page.waitForRequest(
      (request) => request.url() === url && request.isNavigationRequest(),
      { timeout: 10_000 },
    )
    await page.goto(`http://127.0.0.1:${address.port}`, { timeout: 10_000 })
    await loading
    await expect(page).toHaveTitle("Frame policy test")
    await expect(page.frameLocator("iframe").locator("#m-action")).toHaveCount(0, { timeout: 5000 })
  } finally {
    await new Promise<void>((resolve) => {
      fixture.close(() => resolve())
      fixture.closeAllConnections()
    })
  }
})

test("the analytics frame sends a page view from each screen", async ({ page, baseURL }) => {
  const errors = consoleErrors(page)
  const cap = await capture(page, new URL(baseURL!).origin, fakeId)
  for (const [index, path] of pages.slice(0, -1).entries()) {
    await page.goto(path + "?lang=en")
    await expect(page.locator('iframe[title="Analytics"]')).toHaveAttribute(
      "src",
      frameOrigin + "/analytics/frame",
    )
    await expect.poll(() => cap.names.filter((name) => name === "page_view").length).toBe(index + 1)
  }
  expect([...cap.leaks, ...cap.unexpected, ...errors]).toEqual([])
})
