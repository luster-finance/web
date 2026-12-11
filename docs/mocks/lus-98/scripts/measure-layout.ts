import { mkdirSync, writeFileSync } from "node:fs"

// Measures where the pack and the result coin sit in the design-review build, in CSS px.
// Usage: bunx vite build --mode design-review && bun run start --port 5191
//        bun run docs/mocks/lus-98/scripts/measure-layout.ts [outDir]
// Env: BASE_URL (default http://localhost:5191), PW_CHANNEL (default "chrome": Playwright's own Chromium has no
// H.264, so the opening video would render blank). Writes layout.json and screenshots to outDir.
import { chromium, type Page } from "@playwright/test"

const base = process.env.BASE_URL ?? "http://localhost:5191"
const out = process.argv[2] ?? "docs/mocks/lus-98/measure"
mkdirSync(out, { recursive: true })

// The pack's box inside public/gacha/pack.webp (800x1067), from its alpha channel at 50%.
const PACK_IN_WEBP = { x: 182, y: 175, w: 436, h: 701, W: 800, H: 1067 }
const sizes = [
  { name: "1440", width: 1440, height: 900 },
  { name: "390", width: 390, height: 844 },
] as const

type Box = { x: number; y: number; w: number; h: number }
const round = (b: Box): Box => ({
  x: +b.x.toFixed(1),
  y: +b.y.toFixed(1),
  w: +b.w.toFixed(1),
  h: +b.h.toFixed(1),
})

async function rect(page: Page, selector: string): Promise<Box> {
  const r = await page.locator(selector).first().boundingBox()
  if (!r) throw new Error(`no box for ${selector}`)
  return { x: r.x, y: r.y, w: r.width, h: r.height }
}

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? "chrome" })
const report: Record<string, unknown> = {}
for (const size of sizes) {
  const context = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    deviceScaleFactor: 2,
    reducedMotion: "no-preference",
  })
  const page = await context.newPage()

  await page.goto(`${base}/?review=funded`, { waitUntil: "networkidle" })
  await page.locator(".machine .stage > img").waitFor()
  const stage = await rect(page, ".machine .stage")
  const img = await rect(page, ".machine .stage > img")
  const s = img.w / PACK_IN_WEBP.W
  const pack = {
    x: img.x + PACK_IN_WEBP.x * s,
    y: img.y + PACK_IN_WEBP.y * s,
    w: PACK_IN_WEBP.w * s,
    h: PACK_IN_WEBP.h * s,
  }
  await page.screenshot({ path: `${out}/funded-${size.name}.png` })

  await page.goto(`${base}/?review=opening`, { waitUntil: "networkidle" })
  const video = page.locator("video.opening-video")
  await video.waitFor()
  const v = await video.evaluate(async (el: HTMLVideoElement) => {
    el.pause()
    if (el.readyState < 1)
      await new Promise((r) => el.addEventListener("loadedmetadata", r, { once: true }))
    el.pause()
    el.currentTime = 0
    await new Promise((r) => el.addEventListener("seeked", r, { once: true }))
    return { vw: el.videoWidth, vh: el.videoHeight, src: el.currentSrc }
  })
  const el = await rect(page, "video.opening-video")
  // object-fit: contain
  const k = Math.min(el.w / v.vw, el.h / v.vh)
  const content = {
    x: el.x + (el.w - v.vw * k) / 2,
    y: el.y + (el.h - v.vh * k) / 2,
    w: v.vw * k,
    h: v.vh * k,
  }
  await page.screenshot({ path: `${out}/opening-${size.name}.png` })

  await page.goto(`${base}/?review=result`, { waitUntil: "networkidle" })
  await page.locator(".result-img img").waitFor()
  await page.waitForTimeout(600)
  const card = await rect(page, ".result-img")
  const coin = await rect(page, ".result-img img")
  await page.screenshot({ path: `${out}/result-${size.name}.png` })

  report[size.name] = {
    viewport: { width: size.width, height: size.height },
    funded: { stage: round(stage), packImg: round(img), pack: round(pack) },
    opening: {
      src: v.src.replace(base, ""),
      element: round(el),
      videoPx: { w: v.vw, h: v.vh },
      content: round(content),
      cssPerVideoPx: +k.toFixed(5),
    },
    result: {
      card: round(card),
      coin: round(coin),
      coinCenter: { x: +(coin.x + coin.w / 2).toFixed(1), y: +(coin.y + coin.h / 2).toFixed(1) },
    },
  }
  await context.close()
}
await browser.close()
writeFileSync(`${out}/layout.json`, JSON.stringify(report, null, 2) + "\n")
console.log(JSON.stringify(report, null, 2))
