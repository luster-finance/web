import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs"

// Records the four videos (PC and SP, Grail and Common) and the stage screenshots.
// Run from the repository root: bun run docs/mocks/lus-113/prototype/scripts/record.ts
import { chromium, type Browser } from "@playwright/test"

import { frameStats, openPrototype, profiles, root, type Profile, type Session } from "./drive.ts"

const videos = root + "recordings/"
const shots = root + "screenshots/"
mkdirSync(videos, { recursive: true })
mkdirSync(shots, { recursive: true })

// A dot under the finger or cursor, so the video shows where the swipe is. Recording only.
const pointerDot = `
  addEventListener("DOMContentLoaded", () => {
    const dot = document.createElement("div")
    dot.style.cssText =
      "position:fixed;left:-17px;top:-17px;width:34px;height:34px;border-radius:50%;" +
      "border:2px solid rgba(255,255,255,.9);background:rgba(255,255,255,.28);opacity:0;" +
      "pointer-events:none;z-index:99;will-change:transform,opacity"
    document.body.append(dot)
    const at = (e) => (dot.style.transform = "translate3d(" + e.clientX + "px," + e.clientY + "px,0)")
    addEventListener("pointerdown", (e) => { at(e); dot.style.opacity = "1" }, true)
    addEventListener("pointermove", (e) => { at(e); if (e.pointerType === "mouse") dot.style.opacity = e.buttons ? "1" : "0.45" }, true)
    addEventListener("pointerup", () => (dot.style.opacity = "0"), true)
    addEventListener("pointercancel", () => (dot.style.opacity = "0"), true)
  })
`

async function swipeOpen(s: Session, teaser: boolean) {
  await s.page.waitForTimeout(1600)
  if (teaser) {
    // Pull to 40 %, let go, and watch the strip spring back.
    await s.drag(0, 0.4, 520)
    await s.page.waitForTimeout(260)
    await s.release()
    await s.until("idle")
    await s.page.waitForTimeout(700)
  }
  // The opening swipe: a first pull, a short hesitation, then through.
  await s.drag(0, 0.3, 380)
  await s.page.waitForTimeout(120)
  await s.move(0.92, 620)
  await s.release()
  await s.until("open", 4000)
  const gaps = await s.frames()
  await s.until("result", 20_000)
  await s.page.waitForTimeout(1800)
  return gaps
}

async function record(browser: Browser, profile: Profile, tier: "grail" | "common") {
  const size = profiles[profile].viewport!
  const s = await openPrototype(browser, profile, `tier=${tier}&lang=ja`, {
    recordVideo: { dir: videos + ".tmp", size },
  })
  await s.page.addInitScript(pointerDot)
  await s.page.reload()
  await s.until("idle")
  const gaps = await swipeOpen(s, tier === "grail")
  const video = s.page.video()!
  await s.close()
  renameSync(await video.path(), `${videos}${profile}-${tier}.webm`)
  console.log(`${profile}-${tier}.webm`, JSON.stringify(frameStats(gaps)))
  return { gaps, ...frameStats(gaps) }
}

async function screenshots(browser: Browser, profile: Profile) {
  const shot = (s: Session, name: string) =>
    s.page.screenshot({ path: `${shots}${profile}-${name}.jpg`, type: "jpeg", quality: 86 })
  const scale = { deviceScaleFactor: profile === "sp" ? 2 : 1 }
  // 1. Entrance, mid-drop.
  let s = await openPrototype(browser, profile, "tier=grail&lang=ja", scale)
  await s.page.reload()
  await s.until("enter")
  await s.page.waitForTimeout(170)
  await shot(s, "1-enter")
  // 2. Idle.
  await s.until("idle")
  await s.page.waitForTimeout(900)
  await shot(s, "2-idle")
  // 3. Swipe at 50 %.
  await s.drag(0, 0.5, 420)
  await s.page.waitForTimeout(80)
  await shot(s, "3-swipe-50")
  // 4. Open: the strip flies off and the light bursts out.
  await s.move(0.9, 300)
  await s.release()
  await s.until("open", 4000)
  await s.page.waitForTimeout(40)
  await shot(s, "4-open")
  // 5. Contents: the light core, tinted for the tier.
  await s.until("core")
  await s.page.waitForTimeout(760)
  await shot(s, "5-core")
  // 6. Reveal, Grail.
  await s.until("reveal")
  await s.page.waitForTimeout(1250)
  await shot(s, "6-reveal-grail")
  // 7. Result.
  await s.until("result")
  await s.page.waitForTimeout(900)
  await shot(s, "7-result")
  await s.close()
  // 6. Reveal, Common.
  s = await openPrototype(browser, profile, "tier=common&lang=ja", scale)
  await s.tap()
  await s.until("reveal")
  await s.page.waitForTimeout(1250)
  await shot(s, "6-reveal-common")
  await s.close()
  // The waiting state when the draw is slow.
  s = await openPrototype(browser, profile, "tier=grail&lang=ja&delay=1", scale)
  await s.tap()
  await s.until("wait")
  await s.page.waitForTimeout(750)
  await shot(s, "5-waiting")
  await s.close()
}

const browser = await chromium.launch()
const timing: Record<string, Awaited<ReturnType<typeof record>>> = {}
for (const profile of ["pc", "sp"] as const) {
  for (const tier of ["grail", "common"] as const) {
    timing[`${profile}-${tier}`] = await record(browser, profile, tier)
  }
  await screenshots(browser, profile)
}
await browser.close()
rmSync(videos + ".tmp", { recursive: true, force: true })
// The full list of requestAnimationFrame gaps during each recorded swipe, in ms.
writeFileSync(videos + "frames.json", JSON.stringify(timing) + "\n")
