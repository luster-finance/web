// For each menu target: the opening screen shown before the page payload arrives, and the page after it.
// Records the h1 and every card rectangle that reaches into the window, whether those rows are whole,
// and screenshots of both states. bun .local/swap-proof.ts <origin> <tag>
import { mkdir, writeFile } from "node:fs/promises"
import { chromium, devices, webkit } from "/Users/asumayamada/orca/workspaces/web/lus-115-view-transitions/node_modules/@playwright/test"
const [origin, tag] = [process.argv[2]!, process.argv[3]!]
const dir = `shots/lus-117/swap-${tag}`
await mkdir(dir, { recursive: true })
const out: unknown[] = []
for (const [name, type, opts] of [
  ["pc1440-chromium", chromium, { viewport: { width: 1440, height: 1000 } }],
  ["sp390-chromium", chromium, { ...devices["iPhone 14"], defaultBrowserType: undefined, viewport: { width: 390, height: 844 } }],
  ["sp390-webkit", webkit, { ...devices["iPhone 14"], viewport: { width: 390, height: 844 } }],
] as const) {
  const browser = await type.launch()
  for (const [from, to] of [["/profile", "/"], ["/", "/market"], ["/market", "/profile"]] as const) {
    const page = await (await browser.newContext(opts as object)).newPage()
    const errors: string[] = []
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 160)) })
    page.on("pageerror", (e) => errors.push(e.message))
    const gate = Promise.withResolvers<void>()
    await page.route((url) => url.searchParams.has("_rsc"), async (route) => { await gate.promise; await route.continue().catch(() => {}) })
    await page.goto(origin + from + "?lang=ja")
    await page.locator(".account .sign-in").waitFor()
    const snap = () => page.evaluate(() => {
      const r = (e: Element) => { const b = e.getBoundingClientRect(); return [b.x, b.y, b.width, b.height].map((v) => Math.round(v * 10) / 10) }
      const head = [...document.querySelectorAll("#content h1")].find((e) => e.checkVisibility())
      const cards = [...document.querySelectorAll("#content .prizes > li")].filter((e) => e.checkVisibility()).map((e) => ({ box: e.getBoundingClientRect(), rect: r(e) }))
      const inside = cards.filter(({ box }) => box.top < innerHeight)
      const columns = cards.filter(({ box }) => box.top === cards[0]?.box.top).length
      return {
        url: location.pathname, skeleton: !!document.querySelector("[data-route-skeleton]"),
        current: document.querySelector("#main-navigation [aria-current]")?.getAttribute("data-locale-path"),
        h1: head ? [head.textContent, r(head)] : null, scroll: scrollY,
        cardsInWindow: inside.map(({ rect }) => rect),
        rowsWhole: !cards.length || cards.length > inside.length || inside.length % columns === 0,
      }
    })
    await page.evaluate(() => {
      const w = window as unknown as { frames_: unknown[]; stop_: boolean }
      w.frames_ = []; w.stop_ = false
      const tick = (t: number) => {
        const head = [...document.querySelectorAll("#content h1")].find((e) => e.checkVisibility() && e.getBoundingClientRect().top < innerHeight)
        const cards = [...document.querySelectorAll("#content .prizes > li")].filter((e) => e.checkVisibility() && e.getBoundingClientRect().top < innerHeight).length
        // Profile: the wallet card and the coin tab, each with content and height, in skeleton or signed-out form.
        const panels = [...document.querySelectorAll("#content #p-wallet, #content #p-coins")].filter((e) => e.checkVisibility() && e.firstElementChild && e.getBoundingClientRect().height > 0).length
        const first = [...document.querySelectorAll("#content .prizes > li")].find((e) => e.checkVisibility())
        w.frames_.push({ t: Math.round(t), url: location.pathname, opening: !!document.querySelector("[data-route-skeleton]"), h1: head?.textContent ?? null, cards, panels, firstCard: first ? Math.round(first.getBoundingClientRect().height * 10) / 10 : null })
        if (!w.stop_) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    const link = page.locator(`#main-navigation a[data-locale-path="${to}"]`)
    if (name.startsWith("sp")) await link.tap(); else await link.click()
    await page.waitForFunction(() => !!document.querySelector("[data-route-skeleton]"))
    const before = await snap()
    await page.screenshot({ path: `${dir}/${name}${to === "/" ? "-gacha" : to.replace("/", "-")}-opening.png` })
    gate.resolve()
    await page.waitForFunction((p) => location.pathname === p && !document.querySelector("[data-route-skeleton]"), to)
    await page.waitForTimeout(600)
    const after = await snap()
    const frames = (await page.evaluate(() => { const w = window as unknown as { frames_: { url: string; opening: boolean; h1: string | null; cards: number }[]; stop_: boolean }; w.stop_ = true; return w.frames_ }))
    const start = frames.findIndex((f) => f.opening)
    const moved = frames.slice(start)
    const blank = moved.filter((f) => !f.h1 || (to === "/profile" ? (f as unknown as { panels: number }).panels < 2 : f.cards === 0)).length
    await page.screenshot({ path: `${dir}/${name}${to === "/" ? "-gacha" : to.replace("/", "-")}-page.png` })
    const same = JSON.stringify(before.h1) === JSON.stringify(after.h1) && JSON.stringify(before.cardsInWindow) === JSON.stringify(after.cardsInWindow.slice(0, before.cardsInWindow.length))
    out.push({ name, from, to, sameRects: same, framesFromPress: moved.length, blankFrames: blank, before, after, frames: moved, errors })
    console.log(name, from, "→", to, "| opening", before.cardsInWindow.length, "cards, rows whole", before.rowsWhole, "| same rects", same, "| frames", moved.length, "blank", blank, "| current", before.current, after.current, "| errors", errors.length)
    await page.context().close()
  }
  await browser.close()
}
await writeFile(`${dir}/result.json`, JSON.stringify(out, null, 1))
