import { expect, test } from "@playwright/test"

test("deep links render the selected design, series and cluster", async ({ page }) => {
  await page.goto("/shop/owl?cluster=testnet&series=v1")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("梟の銀貨")
  await expect(
    page.getByRole("link", { name: "ガチャに戻る", exact: false }).first(),
  ).toHaveAttribute("href", "/shop?cluster=testnet&series=v1")
  await page.goto("/pay")
  await expect(page.locator("input[value=sol]")).toBeChecked()
  await page.locator("input[value=bonk]").check({ force: true })
  await expect(page.locator("input[value=bonk]")).toBeChecked()
})

test("public metadata, images and uncached payment responses share one origin", async ({
  request,
}) => {
  const metadata = await request.get("/inventory/v3/01.json")
  expect(metadata.ok()).toBe(true)
  expect(await metadata.json()).toMatchObject({ name: "Theron Owl #01" })
  const image = await request.get("/inventory/v3/images/owl.webp")
  expect(image.headers()["content-type"]).toContain("image/webp")
  const config = await request.get("/api/pay/config")
  expect(await config.json()).toMatchObject({
    tokens: expect.arrayContaining([expect.objectContaining({ id: "sol" })]),
  })
  expect(config.headers()["cache-control"]).toBe("no-store")
  const bad = await request.post("/api/pay/quote", { data: "{" })
  expect(bad.status()).toBe(400)
  expect(await bad.json()).toMatchObject({ code: "bad_request" })
  const postedPage = await request.post("/missing")
  expect(postedPage.status()).toBe(405)
  expect(await postedPage.text()).toBe("")
  const trailingPage = await request.get("/pay/", { maxRedirects: 0 })
  expect(trailingPage.status()).toBe(200)
  for (const path of ["/api/", "/api/pay/config/"]) {
    const missing = await request.get(path, { maxRedirects: 0 })
    expect(missing.status()).toBe(404)
    expect(await missing.json()).toEqual({ error: "Not found" })
  }
  const wrongMethod = await request.get("/api/pay/quote")
  expect(wrongMethod.status()).toBe(404)
  expect(await wrongMethod.json()).toEqual({ error: "Not found" })
})
