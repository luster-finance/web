import { readFileSync, readdirSync } from "node:fs"

import { expect } from "@playwright/test"

import { test } from "./test"

test("missing build assets return an uncacheable 404 without falling through to a page", async ({
  request,
}) => {
  for (const extension of ["js", "js.map"]) {
    const response = await request.get(`/_next/static/chunks/LUS119xx.${extension}`)
    expect(response.status()).toBe(404)
    expect(response.headers()["cache-control"]).toBe("no-store")
    expect(await response.text()).toBe("")
  }

  const page = await request.get("/")
  expect(page.ok()).toBe(true)
  expect(page.headers()["content-type"]).toContain("text/html")
  const script = (await page.text()).match(/src="(\/_next\/static\/chunks\/[^"/]+\.js)"/)?.[1]
  expect(script).toBeDefined()
  const asset = await request.get(script!)
  expect(asset.ok()).toBe(true)
  expect(asset.headers()["content-type"]).toMatch(/javascript/)
  expect(asset.headers()["cache-control"]).toContain("immutable")

  const api = await request.get("/api/gacha/status")
  expect(api.ok()).toBe(true)
  expect(api.headers()["content-type"]).toContain("application/json")
})

test("published coin metadata and images are served unchanged with their own types", async ({
  request,
}) => {
  const root = "public/inventory/"
  const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((path) =>
    /\.(?:json|webp)$/.test(path),
  )
  expect(files.filter((path) => path.endsWith(".json"))).toHaveLength(202)
  for (const path of files) {
    const response = await request.get("/inventory/" + path, { maxRedirects: 0 })
    expect(response.status(), path).toBe(200)
    expect(response.headers()["content-type"], path).toContain(
      path.endsWith(".json") ? "application/json" : "image/webp",
    )
    expect((await response.body()).equals(readFileSync(root + path)), path).toBe(true)
  }
})

test("every coin's external_url opens that coin's page", async ({ request }) => {
  for (let serial = 1; serial <= 100; serial++) {
    const file = `public/inventory/${String(serial).padStart(2, "0")}.json`
    const { external_url }: { external_url: string } = JSON.parse(readFileSync(file, "utf8"))
    const response = await request.get(new URL(external_url).pathname, { maxRedirects: 0 })
    expect(response.status(), external_url).toBe(200)
    expect(await response.text(), external_url).toContain(`data-serial="${serial}"`)
  }
})
