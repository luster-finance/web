// LUS-133 design mock: "before" shots. Production (signed out, fresh session) and the local release build
// in design-review mode (simulated signed-in session), which runs the same code as production.
import { chromium, type Page } from "@playwright/test"

const out = new URL("../../docs/evidence/LUS-133/raw/", import.meta.url).pathname
const local = process.env.LOCAL ?? "http://localhost:5191"
const sizes = [
  { name: "pc", width: 1440, height: 900 },
  { name: "sp", width: 390, height: 844 },
] as const

async function settle(page: Page) {
  await page.waitForLoadState("networkidle").catch(() => {})
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(600)
}

const browser = await chromium.launch()
for (const size of sizes) {
  const viewport = { width: size.width, height: size.height }
  const mobile = size.name === "sp"
  // Production, fresh session each time.
  {
    const ctx = await browser.newContext({
      viewport,
      deviceScaleFactor: 2,
      isMobile: mobile,
      hasTouch: mobile,
      locale: "en-US",
    })
    const page = await ctx.newPage()
    await page.goto("https://testnet.luster.finance/?lang=en")
    await page.locator(".account .sign-in").waitFor({ timeout: 30000 })
    await settle(page)
    await page.screenshot({ path: `${out}before-prod-out-${size.name}.png` })
    await page.locator(".pref-trigger").click()
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${out}before-prod-out-${size.name}-lang.png` })
    await ctx.close()
  }
  // Local release build, simulated signed-in session.
  {
    const ctx = await browser.newContext({
      viewport,
      deviceScaleFactor: 2,
      isMobile: mobile,
      hasTouch: mobile,
      locale: "en-US",
    })
    const page = await ctx.newPage()
    await page.goto(local + "/?lang=en")
    await page.locator(".account-trigger").waitFor({ timeout: 60000 })
    await settle(page)
    await page.screenshot({ path: `${out}before-local-in-${size.name}.png` })
    await page.locator(".account-trigger").click()
    await page.waitForTimeout(700)
    await page.screenshot({ path: `${out}before-local-in-${size.name}-account.png` })
    await ctx.close()
  }
}
await browser.close()
console.log("ok", out)
