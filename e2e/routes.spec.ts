import { expect, test } from "@playwright/test"

test("deep links render the selected design, series and cluster", async ({ page }) => {
  await page.goto("/shop/owl?cluster=testnet&series=v1")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("The Owl")
  await expect(
    page.getByRole("link", { name: "Back to the draw", exact: false }).first(),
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

test("opens the indexed gallery and free draw from the V3 home", async ({ page, request }) => {
  await page.goto("/?signer=injected")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("One coin per draw.")
  await page.getByRole("link", { name: "Browse all 100" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("The gallery")
  await page.getByRole("button", { name: "In escrow", exact: true }).click()
  await expect(page).toHaveURL(/status=escrow/)
  await page.goto("/draw?signer=injected")
  await expect(page.getByRole("button", { name: "Sign in to draw" })).toBeVisible()
  await expect(page.getByRole("heading", { name: "Prize pool" })).toBeVisible()
  await expect(page.getByRole("heading", { name: "DROP RATES" })).toBeVisible()
  await expect(page.getByText("expected value per draw")).toBeVisible()
  await expect(page.getByRole("link", { name: "Pay ¥500 with tokens" })).toHaveAttribute(
    "href",
    "/pay",
  )
  const inventory = await request.get("/api/v3/inventory?limit=1")
  expect(inventory.status()).toBe(200)
  expect(await inventory.json()).toMatchObject({ edition: "V3", counts: { size: 100 }, limit: 1 })
})

test("public routes expose their main heading and canonical URL before JavaScript runs", async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({ javaScriptEnabled: false, baseURL })
  try {
    const page = await context.newPage()
    for (const path of ["/", "/draw", "/coins", "/activity", "/portfolio", "/pay"]) {
      await page.goto(path)
      expect(await page.locator("main h1").count()).toBe(1)
      await expect(page.locator('head meta[name="description"]')).toHaveAttribute("content", /\S/)
      await expect(page.locator('head link[rel="canonical"]')).toHaveAttribute(
        "href",
        "https://testnet.luster.finance" + path,
      )
    }
  } finally {
    await context.close()
  }
})
