// LUS-133 design mock: "after" shots from the local design-review build, plus keyboard and persistence checks.
import { writeFileSync } from "node:fs"

import { chromium, webkit, type Page } from "@playwright/test"

const out = new URL("../../docs/evidence/LUS-133/raw/", import.meta.url).pathname
const local = process.env.LOCAL ?? "http://localhost:5191"
const sizes = [
  { name: "pc", width: 1440, height: 900 },
  { name: "sp", width: 390, height: 844 },
] as const
const report: Record<string, unknown> = {}

async function open(page: Page, query: string) {
  await page.goto(local + "/?lang=en" + query)
  await page.locator(".account > :not(.sk)").first().waitFor({ timeout: 60000 })
  await page.waitForLoadState("networkidle").catch(() => {})
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(700)
}
const focused = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null
    return el
      ? `${el.tagName.toLowerCase()}.${el.className}[${el.getAttribute("role") ?? ""}] ${el.getAttribute("aria-label") ?? el.textContent?.trim()}`
      : null
  })

for (const [engineName, engine] of [
  ["chromium", chromium],
  ["webkit", webkit],
] as const) {
  const browser = await engine.launch()
  for (const size of sizes) {
    const mobile = size.name === "sp"
    const ctx = await browser.newContext({
      viewport: { width: size.width, height: size.height },
      deviceScaleFactor: 2,
      isMobile: mobile && engineName === "chromium" ? true : undefined,
      hasTouch: mobile,
      locale: "en-US",
    })
    const page = await ctx.newPage()
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(e.message))
    const tag = `${engineName}-${size.name}`
    // Signed out: only the globe is gone.
    await open(page, "&review=guest")
    await page.screenshot({ path: `${out}after-out-${tag}.png` })
    // Signed in, default avatar (A).
    await open(page, "")
    await page.screenshot({ path: `${out}after-in-${tag}.png` })
    await page.locator(".menu-trigger").click()
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${out}after-menu-${tag}.png` })
    await page.locator(".menu-language").click()
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${out}after-menu-langs-${tag}.png` })
    await page.keyboard.press("Escape")
    await page.waitForTimeout(300)
    await page.locator(".account-trigger").click()
    await page.waitForTimeout(700)
    await page.screenshot({ path: `${out}after-account-${tag}.png` })
    await page.keyboard.press("Escape")
    // Avatar candidates B and C in the real header.
    if (engineName === "chromium")
      for (const style of ["facets", "glow", "segments"]) {
        await open(page, "&avatar=" + style)
        await page.screenshot({ path: `${out}after-in-${style}-${tag}.png` })
        await page.locator(".account-trigger").click()
        await page.waitForTimeout(700)
        await page.screenshot({ path: `${out}after-account-${style}-${tag}.png` })
        await page.keyboard.press("Escape")
      }
    // Keyboard: Enter opens, ArrowRight expands, ArrowDown moves, Escape closes and returns focus.
    await open(page, "")
    const keys: Record<string, unknown> = {}
    await page.locator(".menu-trigger").focus()
    await page.keyboard.press("Enter")
    await page.waitForTimeout(250)
    keys.afterEnter = await focused(page)
    await page.keyboard.press("ArrowRight")
    await page.waitForTimeout(150)
    keys.expanded = await page.locator(".menu-language").getAttribute("aria-expanded")
    await page.keyboard.press("ArrowDown")
    keys.afterArrowDown = await focused(page)
    await page.keyboard.press("ArrowDown")
    keys.afterArrowDown2 = await focused(page)
    await page.keyboard.press("ArrowLeft")
    keys.afterArrowLeft = await focused(page)
    keys.collapsed = await page.locator(".menu-language").getAttribute("aria-expanded")
    await page.keyboard.press("Escape")
    await page.waitForTimeout(250)
    keys.afterEscape = await focused(page)
    keys.panelOpenAfterEscape = await page.locator(".site-menu-panel[data-open]").count()
    // Persistence: choose 日本語, then load the page without ?lang.
    await page.locator(".menu-trigger").click()
    await page.locator(".menu-language").click()
    await page.locator('#site-menu-languages [lang="ja"]').click()
    await page.waitForTimeout(400)
    const afterChoose = {
      lang: await page.evaluate(() => document.documentElement.lang),
      url: page.url(),
      cookie: (await ctx.cookies()).find((c) => c.name === "luster_locale")?.value,
      focus: await focused(page),
    }
    await page.goto(local + "/")
    await page.locator(".account > :not(.sk)").first().waitFor({ timeout: 60000 })
    const afterReload = {
      lang: await page.evaluate(() => document.documentElement.lang),
      currency: await page.evaluate(() => document.documentElement.dataset.currency),
      menuLabel: await page.locator(".menu-trigger").getAttribute("aria-label"),
    }
    await page.waitForTimeout(500)
    await page.locator(".menu-trigger").click()
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${out}after-menu-ja-${tag}.png` })
    report[tag] = { keys, afterChoose, afterReload, errors }
    await ctx.close()
  }
  await browser.close()
}
writeFileSync(
  new URL("../../docs/evidence/LUS-133/checks.json", import.meta.url),
  JSON.stringify(report, null, 2),
)
console.log(JSON.stringify(report, null, 2))
