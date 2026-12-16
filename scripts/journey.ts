// The main path on a pinned preview, the way a visitor moves: Market → Profile → Gacha → Market → coin → back.
// Records each step's URL and h1, the body text, every request's origin, console errors and document loads.
//   bun .local/pm/journey.ts <url> <chromium|webkit> <width>
import { writeFile } from "node:fs/promises"
import { chromium, devices, webkit } from "@playwright/test"
const [base, engine = "chromium", width = "1440"] = process.argv.slice(2)
const phone = Number(width) < 640
const browser = await (engine === "webkit" ? webkit : chromium).launch()
const ctx = await browser.newContext(phone ? { ...devices["iPhone 14"], viewport: { width: 390, height: 844 } } : { viewport: { width: 1440, height: 1000 } })
const page = await ctx.newPage()
const origins = new Map<string, number>()
const errors: string[] = []
let documents = 0
page.on("request", (r) => {
  const o = new URL(r.url()).origin
  origins.set(o, (origins.get(o) ?? 0) + 1)
  if (r.resourceType() === "document") documents++
})
page.on("console", (m) => m.type() === "error" && errors.push(m.text()))
page.on("pageerror", (e) => errors.push(String(e)))
const steps: unknown[] = []
const record = async (label: string) => {
  await page.waitForLoadState("networkidle").catch(() => {})
  steps.push(await page.evaluate((label) => ({
    label,
    url: location.pathname + location.search,
    h1: document.querySelector("#content h1")?.textContent?.trim(),
    current: document.querySelector("#main-navigation [aria-current]")?.getAttribute("data-locale-path"),
    body: (document.querySelector("#content") as HTMLElement)?.innerText.trim().slice(0, 80).replace(/\s+/g, " "),
    chars: (document.querySelector("#content") as HTMLElement)?.innerText.trim().length,
  }), label))
}
const tap = async (selector: string) => {
  const box = (await page.locator(selector).first().boundingBox())!
  if (phone) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
  else await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
}
const menu = (path: string) => `#main-navigation a[data-locale-path="${path}"]`
await page.goto(base + "/market?lang=ja")
await page.locator(".account .sign-in, .account-trigger").first().waitFor()
await record("open Market")
documents = 0
for (const [path, label] of [["/profile", "Profile"], ["/", "Gacha"], ["/market", "Market"]] as const) {
  await tap(menu(path))
  await page.waitForURL((url) => url.pathname === path)
  await record("menu → " + label)
}
await tap("#content .prize[data-serial]")
await page.waitForURL((url) => url.pathname.startsWith("/coins/"))
await record("coin detail")
await page.goBack()
await page.waitForURL((url) => url.pathname === "/market")
await record("back")
const result = { base, engine, width: Number(width), steps, documentsAfterOpen: documents, origins: Object.fromEntries(origins), consoleErrors: errors }
await writeFile(`.local/shots/journey-${engine}-${width}.json`, JSON.stringify(result, null, 1))
console.log(JSON.stringify({ engine, width, steps: steps.map((s: any) => `${s.label}: ${s.url} h1=${s.h1} tab=${s.current} chars=${s.chars}`), documentsAfterOpen: documents, origins: Object.fromEntries(origins), consoleErrors: errors }, null, 1))
await browser.close()
