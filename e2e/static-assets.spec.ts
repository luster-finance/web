import { expect, test } from "@playwright/test"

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

  const api = await request.get("/api/pay/config")
  expect(api.ok()).toBe(true)
  expect(api.headers()["content-type"]).toContain("application/json")
})
