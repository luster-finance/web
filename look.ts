import { chromium, webkit, devices } from "/Users/asumayamada/orca/workspaces/web/lus-115-view-transitions/node_modules/@playwright/test"
const origin = process.argv[2]!, tag = process.argv[3]!
const out: unknown[] = []
for (const [name, type, opts] of [["pc1440-chromium", chromium, { viewport: { width: 1440, height: 1000 } }], ["sp390-webkit", webkit, { ...devices["iPhone 14"] }]] as const) {
  const b = await type.launch(); const p = await (await b.newContext(opts as any)).newPage(); const errors: string[] = []
  p.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") errors.push(m.type() + ": " + m.text().slice(0, 160)) }); p.on("pageerror", (e) => errors.push("pageerror: " + e.message))
  await p.goto(origin + "/?lang=ja"); await p.waitForTimeout(2500); const start = await p.evaluate(() => performance.timeOrigin)
  const steps: unknown[] = []
  for (const path of ["/market", "/profile", "/", "/market"]) {
    if (name.startsWith("sp")) await p.locator(`#main-navigation a[data-locale-path="${path}"]`).tap(); else await p.locator(`#main-navigation a[data-locale-path="${path}"]`).click()
    await p.waitForURL((u) => u.pathname === path); await p.waitForTimeout(1200)
    steps.push({ url: p.url(), h1: await p.locator("main h1").first().textContent(), current: await p.locator("#main-navigation [aria-current]").getAttribute("data-locale-path") })
    await p.screenshot({ path: `shots/lus-117/look-${tag}-${name}-${path === "/" ? "gacha" : path.slice(1)}.png` })
  }
  await p.locator(".market-catalog .prize").first().click(); await p.waitForURL(/\/coins\//); await p.waitForTimeout(1000); steps.push({ url: p.url(), h1: await p.locator("main h1").first().textContent() })
  await p.goBack(); await p.waitForURL(/\/market/); await p.waitForTimeout(800); steps.push({ url: p.url(), scroll: await p.evaluate(() => scrollY) })
  out.push({ name, sameDocument: start === (await p.evaluate(() => performance.timeOrigin)), steps, errors }); await b.close()
}
console.log(JSON.stringify(out, null, 1))
