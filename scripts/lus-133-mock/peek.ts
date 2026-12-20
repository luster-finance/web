import { chromium } from "@playwright/test"
const [url, path, w = "1440", click = ""] = process.argv.slice(2)
const b = await chromium.launch()
const p = await b.newPage({ viewport: { width: Number(w), height: 700 }, deviceScaleFactor: 2 })
p.on("pageerror", (e) => console.log("pageerror", e.message))
p.on("console", (m) => m.type() === "error" && console.log("console", m.text()))
await p.goto(url)
await p.locator(".account > *:not(.sk)").first().waitFor({ timeout: 60000 })
await p.waitForTimeout(800)
for (const sel of click.split(",").filter(Boolean)) {
  await p.locator(sel).first().click()
  await p.waitForTimeout(400)
}
await p.screenshot({ path, clip: { x: 0, y: 0, width: Number(w), height: 420 } })
await b.close()
