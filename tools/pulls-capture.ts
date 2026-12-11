// Before/after capture for the Profile pull row (temporary, not committed). Usage: bun .local/pulls-capture.ts <baseURL> <outDir>
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { chromium, devices, webkit } from "@playwright/test"
import { Keypair } from "@solana/web3.js"
import { poolAddress } from "../src/contracts/inventory-draw"
import { recordedDraw } from "../src/gacha/recorded-draw"
import { injectWallet } from "../e2e/wallet"

const [base, out] = process.argv.slice(2)
mkdirSync(out, { recursive: true })
const report: Record<string, unknown> = {}
for (const width of [1440, 390]) {
  const phone = width === 390
  const browser = await (phone ? webkit : chromium).launch()
  const context = await browser.newContext(phone ? devices["iPhone 14"] : { viewport: { width, height: 900 } })
  const page = await context.newPage()
  const consoleLines: string[] = []
  page.on("console", (m) => (m.type() === "error" || m.type() === "warning") && consoleLines.push(m.text()))
  const wallet = Keypair.generate()
  const address = wallet.publicKey.toBase58()
  await injectWallet(page, wallet, { beforeSign: () => { throw new Error("Read-only capture") } })
  await page.addInitScript(({ key, draws }) => localStorage.setItem(key, JSON.stringify({ draws })), {
    key: ["luster-v3", poolAddress.toBase58(), address].join(":"),
    draws: [{ ...recordedDraw, owner: address, indexedSlot: recordedDraw.indexed.slot }, { serial: 62, at: Date.UTC(2026, 10, 20, 10, 30) }],
  })
  await page.route("https://api.devnet.solana.com/**", (route) =>
    route.fulfill({ json: { jsonrpc: "2.0", id: route.request().postDataJSON().id, result: { context: { slot: 1 }, value: 100000000 } } }),
  )
  await page.goto(base + "/profile?lang=en&signer=injected")
  await page.locator(".account button").click()
  await page.getByText("Pulls", { exact: true }).click()
  const row = page.locator("#p-pulls .rows li").first()
  await row.scrollIntoViewIfNeeded()
  const r = (await row.boundingBox())!
  const b = (await row.getByRole("button").boundingBox())!
  const press = { x: r.x + r.width * 0.7, y: r.y + r.height / 2 }
  // The hit area is the whole row when its edges, the press point and the tier label all resolve to the button.
  const rowHits = await row.evaluate((li, press) => {
    const button = li.querySelector("button")
    const r = li.getBoundingClientRect()
    const t = li.querySelector(".tier-label")!.getBoundingClientRect()
    const at = (x: number, y: number) => document.elementFromPoint(x, y)?.closest("button") === button
    return [at(r.left + 4, r.top + 2), at(r.right - 60, r.bottom - 2), at(press.x, press.y), at(t.left + t.width / 2, t.top + t.height / 2)].every(Boolean)
  }, press)
  const hit = rowHits ? r : b
  // Outline the keyboard target (solid) and the press point (dot) on top of the page, without taking pointer events.
  await page.evaluate(({ b, hit, press }) => {
    const mark = (style: string) => { const d = document.createElement("div"); d.className = "capture-mark"; d.style.cssText = "position:fixed;pointer-events:none;z-index:2147483647;" + style; document.body.append(d) }
    mark(`left:${hit.x}px;top:${hit.y}px;width:${hit.width}px;height:${hit.height}px;outline:2px dashed #3e63dd;outline-offset:-2px`)
    mark(`left:${b.x}px;top:${b.y}px;width:${b.width}px;height:${b.height}px;outline:2px solid #e5484d`)
    mark(`left:${press.x - 8}px;top:${press.y - 8}px;width:16px;height:16px;border-radius:50%;background:#e5484d`)
  }, { b, hit, press })
  await page.screenshot({ path: join(out, `target-${width}.png`) })
  await page.evaluate(() => document.querySelectorAll(".capture-mark").forEach((n) => n.remove()))
  if (phone) await page.touchscreen.tap(press.x, press.y)
  else await page.mouse.click(press.x, press.y)
  await page.waitForTimeout(1500)
  const open = await page.getByRole("dialog", { name: "Draw result" }).isVisible()
  await page.screenshot({ path: join(out, `after-press-${width}.png`) })
  report[width] = { engine: phone ? "webkit" : "chromium", url: page.url(), sameOrigin: new URL(page.url()).origin === new URL(base).origin, row: [r.width, r.height].map(Math.round), keyboardTarget: [b.width, b.height].map(Math.round), hitArea: [hit.width, hit.height].map(Math.round), press: [press.x, press.y].map(Math.round), resultOpenAfterRowPress: open, proofShown: open && (await page.locator("dialog[open] .proof summary").isVisible()), consoleLines }
  await browser.close()
}
writeFileSync(join(out, "capture.json"), JSON.stringify(report, null, 2))
console.log(JSON.stringify(report))
