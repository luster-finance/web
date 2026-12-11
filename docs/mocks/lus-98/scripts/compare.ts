import { mkdirSync } from "node:fs"

// Shows the hand-offs in the real app: the idle still next to video frame 0, and the last video frame next to the
// result card, at 1440x900 and 390x844. It copies the new videos over public/gacha/opening-*.mp4, builds the
// design-review Worker, screenshots it, and restores public/ with git, so nothing outside docs/ changes.
// Usage: bun run docs/mocks/lus-98/scripts/compare.ts   (port 5192; needs Google Chrome for H.264)
import { chromium, type Page } from "@playwright/test"
import { $ } from "bun"

const ROOT = "docs/mocks/lus-98"
const OUT = `${ROOT}/compare`
const WORK = `${ROOT}/.work/compare`
const PORT = 5192
const base = `http://localhost:${PORT}`
mkdirSync(OUT, { recursive: true })
mkdirSync(WORK, { recursive: true })

await $`cp ${ROOT}/opening-9x16.mp4 public/gacha/opening-9x16.mp4`
await $`cp ${ROOT}/opening-4x5.mp4 public/gacha/opening-4x5.mp4`
let server: ReturnType<typeof Bun.spawn> | undefined
try {
  await $`bunx vite build --mode design-review`.quiet()
  server = Bun.spawn(["bun", "run", "start", "--port", String(PORT), "--strictPort"], {
    stdout: "ignore",
    stderr: "ignore",
  })
  for (let i = 0; i < 60; i++) {
    if (
      await fetch(base)
        .then((r) => r.ok)
        .catch(() => false)
    )
      break
    await Bun.sleep(500)
  }

  const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? "chrome" })
  const seek = (page: Page, at: "start" | "end") =>
    page.locator("video.opening-video").evaluate(async (v: HTMLVideoElement, at) => {
      // Every wait is capped: a seek to the current time fires no "seeked" event.
      const wait = (p: Promise<unknown>) =>
        Promise.race([p, new Promise((r) => setTimeout(r, 3000))])
      const once = (type: string) => new Promise((r) => v.addEventListener(type, r, { once: true }))
      v.pause()
      if (v.readyState < 2) await wait(once("loadeddata"))
      v.pause()
      if (at === "start") {
        const seeked = once("seeked")
        v.currentTime = 0.001
        await wait(seeked)
        await wait(new Promise((r) => v.requestVideoFrameCallback(() => r(null))))
        return
      }
      // The local preview serves the file without range support, so the video cannot seek: play it and pause on
      // the last two frames instead.
      v.currentTime = 0
      await new Promise<void>((done) => {
        const check = (_: number, meta: VideoFrameCallbackMetadata) => {
          if (meta.mediaTime >= v.duration - 2 / 24) {
            v.pause()
            done()
          } else v.requestVideoFrameCallback(check)
        }
        v.requestVideoFrameCallback(check)
        void v.play()
      })
    }, at)
  for (const size of [
    { name: "1440", width: 1440, height: 900 },
    { name: "390", width: 390, height: 844 },
  ]) {
    const shot = async (
      path: string,
      reducedMotion: "reduce" | "no-preference",
      act: (p: Page) => Promise<unknown>,
    ) => {
      const context = await browser.newContext({
        viewport: size,
        deviceScaleFactor: 2,
        reducedMotion,
      })
      const page = await context.newPage()
      await page.goto(`${base}${path}`, { waitUntil: "networkidle" })
      await act(page)
      await page.waitForTimeout(300)
      const file = `${WORK}/${size.name}-${path.replace(/\W+/g, "-")}.png`
      await page.screenshot({ path: file })
      await context.close()
      return file
    }
    // The still: reduced motion hides the idle loop video, so only pack.webp shows.
    const idle = await shot("/?review=funded", "reduce", (p) =>
      p.locator(".machine .stage > img").waitFor(),
    )
    const first = await shot("/?review=opening", "no-preference", (p) => seek(p, "start"))
    const end = await shot("/?review=opening&end", "no-preference", (p) => seek(p, "end"))
    const result = await shot("/?review=result", "no-preference", (p) =>
      p.locator(".result-img img").waitFor(),
    )
    const FONT = "/System/Library/Fonts/Supplemental/Arial.ttf"
    const panel = (img: string, label: string) => [
      "(",
      img,
      "-resize",
      "50%",
      "-gravity",
      "north",
      "-background",
      "white",
      "-splice",
      "0x40",
      "-font",
      FONT,
      "-pointsize",
      "24",
      "-annotate",
      "+0+8",
      label,
      "-bordercolor",
      "#999999",
      "-border",
      "2",
      ")",
    ]
    const pair = (a: string, la: string, b: string, lb: string, out: string) =>
      $`magick ${[...panel(a, la), ...panel(b, lb), "+append", out]}`
    await pair(
      idle,
      "Idle still /?review=funded",
      first,
      "Video frame 0 /?review=opening",
      `${OUT}/${size.name}-idle-vs-frame0.png`,
    )
    await pair(
      end,
      "Last video frame",
      result,
      "Result /?review=result",
      `${OUT}/${size.name}-end-vs-result.png`,
    )
  }
  await browser.close()
} finally {
  server?.kill()
  await $`git checkout -- public/gacha/opening-9x16.mp4 public/gacha/opening-4x5.mp4`
  await $`bunx vite build --mode design-review`.quiet()
}
console.log((await $`git status --short public src`.text()) || "public/ and src/ unchanged")
