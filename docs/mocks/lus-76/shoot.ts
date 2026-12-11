import { fileURLToPath, pathToFileURL } from "node:url"

// Screenshots of the LUS-76 mocks at 1440 and 390. Run from the repository root:
//   bun run docs/mocks/lus-76/shoot.ts [name…]
// Writes shots/<screen>-<variant>-<width>.png (first screen), plus …-<width>-full.png (whole page) for the main screens.
import { chromium } from "@playwright/test"

const here = fileURLToPath(new URL(".", import.meta.url))
const shots: [name: string, page: string][] = [
  ["top-gacha", "top.html"],
  ["top-scrolled", "top.html"],
  ["draw-sealed", "draw.html?frame=sealed"],
  ["draw-reveal", "draw.html?frame=reveal"],
  ["draw-final", "draw.html?frame=final"],
  ["coin-owl10", "coin.html"],
  ["market-all", "market.html"],
  ["menu-open", "top.html?menu=open"],
  ["flow-1-signed-out", "top.html?state=out"],
  ["flow-2-sign-in", "top.html?state=signin"],
  ["flow-3-no-sol", "top.html?state=empty"],
  ["flow-4-add-sol", "top.html?state=add"],
  ["onboarding-step1", "onboarding.html?step=1"],
  ["onboarding-step2", "onboarding.html?step=2"],
  ["onboarding-step3", "onboarding.html?step=3"],
]
const only = process.argv.slice(2)
const sizes = [
  { width: 1440, height: 900, mobile: false },
  { width: 390, height: 844, mobile: true },
]
const browser = await chromium.launch()
for (const size of sizes) {
  const context = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    deviceScaleFactor: size.mobile ? 2 : 1,
    isMobile: size.mobile,
    hasTouch: size.mobile,
    reducedMotion: "reduce",
  })
  const page = await context.newPage()
  page.on("console", (message) => {
    if (message.type() === "error") console.error(`console ${message.text()}`)
  })
  for (const [name, file] of shots) {
    if (only.length && !only.includes(name)) continue
    if ((name === "menu-open" || name === "top-scrolled") && !size.mobile) continue
    const [path, query] = file.split("?")
    const url = pathToFileURL(here + path).href + (query ? "?" + query : "")
    await page.goto(url)
    await page.evaluate(() => document.fonts.ready)
    // Scroll the coins under the Draw bar, then let images decode and the menu finish its 200ms fade.
    if (name === "top-scrolled") await page.evaluate(() => window.scrollTo(0, 900))
    await page.waitForTimeout(700)
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    if (overflow > 0) console.error(`${name} ${size.width}: ${overflow}px horizontal overflow`)
    await page.screenshot({ path: `${here}shots/${name}-${size.width}.png` })
    // Whole pages only for the screens the contact sheet links; states and sheets need the first screen only.
    if (["top-gacha", "coin-owl10", "market-all"].includes(name))
      await page.screenshot({ path: `${here}shots/${name}-${size.width}-full.png`, fullPage: true })
    console.log(`${name}-${size.width}`)
  }
  await context.close()
}
await browser.close()
