import { linkSync, mkdirSync, rmSync, writeFileSync } from "node:fs"

// Turns the chosen Veo take into the delivered files: retime, the two framings, H.264 at 2 MB or less, posters,
// key frames and the contact sheet. Free (local ffmpeg only).
// Usage: bun run docs/mocks/lus-98/scripts/finish.ts [take.mp4]   (default .work/draft-3.mp4)
// Env: FFMPEG, an ffmpeg with libx264 and libwebp. By default the one in the imageio-ffmpeg 0.8.2 wheel, via uvx.
import { $ } from "bun"

import { peak } from "./peak"
import { timing } from "./timing"

const ROOT = "docs/mocks/lus-98"
const WORK = `${ROOT}/.work`
const take = process.argv[2] ?? `${WORK}/draft-3.mp4`
const ffmpeg =
  process.env.FFMPEG ??
  (
    await $`uvx --from imageio-ffmpeg==0.8.2 python -c ${"import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())"}`.text()
  ).trim()
const FPS = 24
const MAX_BYTES = 2_000_000

// --- Layout, from measure/layout.json (CSS px) and the first keyframe (master px).
const PACK = { x: 245.7, y: 476.3, w: 588.5, h: 946.6 } // master 1080x1920, frame 0
const IDLE_PACK_W = { pc: 261.0, mobile: 118.0 } // idle pack width on the stage, 1440 and 390
const CSS_PER_PX = { pc: 448 / 1080, mobile: 548.6 / 1920 } // opening video content box / file px
const COIN = { pc: { x: 0.5, y: 0.3038 }, mobile: { x: 0.5, y: 0.2461 } } // result coin centre, share of the file

// --- Retime: the rest is static and the glow after the peak only settles, so those two are sped up; the tear
// and the light run at their generated speed, so no moving frame is dropped or repeated.
const REST_MS = 600
const TAIL_SPEED = 2

const t = await timing(take, FPS)
const last = t.frames - 1
const msPerFrame = 1000 / FPS
const anchors: [number, number][] = [[0, 0]] // [source frame, output ms]
anchors.push([t.tearStart.frame, REST_MS])
anchors.push([t.lightStart.frame, REST_MS + (t.lightStart.frame - t.tearStart.frame) * msPerFrame])
anchors.push([
  t.lightPeak.frame,
  anchors[2]![1] + (t.lightPeak.frame - t.lightStart.frame) * msPerFrame,
])
anchors.push([last, anchors[3]![1] + ((last - t.lightPeak.frame) * msPerFrame) / TAIL_SPEED])
const outCount = Math.round(anchors[4]![1] / msPerFrame) + 1
const sourceAt = (ms: number) => {
  for (let i = 1; i < anchors.length; i++) {
    const [f0, m0] = anchors[i - 1]!
    const [f1, m1] = anchors[i]!
    if (ms <= m1) return Math.round(f0 + ((ms - m0) / (m1 - m0)) * (f1 - f0))
  }
  return last
}
const map = Array.from({ length: outCount }, (_, k) =>
  k === outCount - 1 ? last : sourceAt(k * msPerFrame),
)
const outFrame = (src: number) => map.findIndex((s) => s >= src)

// --- Source frames at master size, then the retimed sequence as hard links.
for (const d of ["src", "seq"]) rmSync(`${WORK}/${d}`, { recursive: true, force: true })
mkdirSync(`${WORK}/src`)
mkdirSync(`${WORK}/seq`)
await $`${ffmpeg} -v error -i ${take} -vf scale=1080:1920:flags=lanczos -start_number 0 ${WORK}/src/%04d.png`
map.forEach((s, k) =>
  linkSync(
    `${WORK}/src/${String(s).padStart(4, "0")}.png`,
    `${WORK}/seq/${String(k).padStart(4, "0")}.png`,
  ),
)

// --- Where the light ends up, measured on the master's last and brightest frames.
const endPeak = await peak(`${WORK}/src/${String(last).padStart(4, "0")}.png`)
const brightPeak = await peak(`${WORK}/src/${String(t.lightPeak.frame).padStart(4, "0")}.png`)

// PC 4:5: a 4:5 crop sized so the pack matches the idle pack width, kept wide enough below the pack for the whole
// contact shadow (it fades into the background by master y 1470), and as high as that allows toward the coin.
const pcScale = IDLE_PACK_W.pc / CSS_PER_PX.pc / PACK.w
const cropW = Math.round(1080 / pcScale / 8) * 8
const cropH = (cropW * 5) / 4
const cropX = (1080 - cropW) / 2
const SHADOW_END = 1470
const idealY = endPeak.y - COIN.pc.y * cropH
const cropY = Math.max(0, Math.round(Math.max(idealY, SHADOW_END - cropH) / 2) * 2)
const pc = { w: cropW, h: cropH, x: cropX, y: cropY, scale: 1080 / cropW }

// Mobile 9:16: scaled about the end peak so the pack matches the idle pack width and the peak lands on the coin;
// the cream border is filled by repeating the edge pixels.
const mScale = IDLE_PACK_W.mobile / CSS_PER_PX.mobile / PACK.w
const mW = Math.round((1080 * mScale) / 2) * 2
const mH = Math.round((1920 * mScale) / 2) * 2
const m = mW / 1080
const mX = Math.round(COIN.mobile.x * 1080 - endPeak.x * m)
const mY = Math.round(COIN.mobile.y * 1920 - endPeak.y * m)
const mobile = { w: mW, h: mH, x: mX, y: mY, scale: m }

// Repeating the edge pixels draws faint streaks, so a very smooth copy (shrunk to 27x48, scaled back up) is blended
// into the border through a mask that is white in the border and fades to black about 50 px inside the content.
// The fill gets light temporal grain like Veo's own frames; without it x264 quantizes it into flat 1-2 level bands.
const mobileMask = `${WORK}/mobile-mask.png`
await $`magick -size 1080x1920 xc:white -fill black -draw ${`rectangle ${mX + 40},${mY + 40} ${mX + mW - 41},${mY + mH - 41}`} -blur 0x25 -type TrueColor ${mobileMask}`
// Veo drifted the background from #F6F4EE to about #F8F4EE (red +2); this grade puts it back on the app's cream.
const GRADE = "colorchannelmixer=rr=0.992"
// Encode with the BT.709 matrix and tag it, so Chrome and ffmpeg decode the same RGB (an untagged file showed the
// background as #F9F6F0 in Chrome against the sheet's #F6F4EE).
const TO_YUV = "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p"
const framings: Record<string, { inputs: string[]; graph: string }> = {
  "9x16": {
    inputs: ["-loop", "1", "-i", mobileMask],
    graph:
      `[0:v]${GRADE},scale=${mW}:${mH}:flags=lanczos,format=gbrp,pad=1080:1920:${mX}:${mY}:color=0xF6F4EE,` +
      `fillborders=left=${mX}:right=${1080 - mX - mW}:top=${mY}:bottom=${1920 - mY - mH}:mode=smear,split[a][b];` +
      `[b]scale=27:48:flags=area,scale=1080:1920:flags=bicubic,noise=alls=3:allf=t+u[blur];[1:v]format=gbrp[mask];[a][blur][mask]maskedmerge,${TO_YUV}`,
  },
  "4x5": {
    inputs: [],
    graph: `[0:v]${GRADE},crop=${cropW}:${cropH}:${cropX}:${cropY},scale=1080:1350:flags=lanczos,${TO_YUV}`,
  },
}

// --- Encode each framing at the lowest CRF that fits in 2 MB.
const encoded: Record<string, { crf: number; bytes: number; ffmpeg: string }> = {}
for (const [name, f] of Object.entries(framings)) {
  const out = `${ROOT}/opening-${name}.mp4`
  for (let crf = 16; crf <= 30; crf++) {
    const args = [
      "-v",
      "error",
      "-y",
      "-framerate",
      String(FPS),
      "-i",
      `${WORK}/seq/%04d.png`,
      ...f.inputs,
      "-filter_complex",
      f.graph,
      "-frames:v",
      String(outCount),
      "-c:v",
      "libx264",
      "-preset",
      "veryslow",
      "-crf",
      String(crf),
      "-profile:v",
      "high",
      "-aq-mode",
      "3",
      "-colorspace",
      "bt709",
      "-color_primaries",
      "bt709",
      "-color_trc",
      "bt709",
      "-color_range",
      "tv",
      "-r",
      String(FPS),
      "-an",
      "-movflags",
      "+faststart",
      out,
    ]
    await $`${ffmpeg} ${args}`
    const bytes = Bun.file(out).size
    encoded[name] = {
      crf,
      bytes,
      ffmpeg: `ffmpeg ${args.map((a) => (/[\s,:=]/.test(a) ? `'${a}'` : a)).join(" ")}`,
    }
    if (bytes <= MAX_BYTES) break
  }
}

// --- Posters, key frames and the contact sheet, all taken from the encoded files.
const beats = {
  "0-first": 0,
  "1-mid-tear": Math.round((outFrame(t.tearStart.frame) + outFrame(t.lightStart.frame)) / 2),
  "2-light-start": outFrame(t.lightStart.frame),
  "3-light-peak": outFrame(t.lightPeak.frame),
  "4-last": outCount - 1,
}
mkdirSync(`${ROOT}/frames`, { recursive: true })
const grab = (src: string, n: number, out: string) =>
  $`${ffmpeg} -v error -y -i ${src} -vf ${`select=eq(n\\,${n})`} -frames:v 1 ${out}`
for (const name of Object.keys(framings)) {
  const src = `${ROOT}/opening-${name}.mp4`
  for (const [beat, n] of Object.entries(beats))
    await grab(src, n, `${ROOT}/frames/${name}-${beat}.png`)
  await $`cwebp -quiet -q 90 ${ROOT}/frames/${name}-0-first.png -o ${ROOT}/poster-${name}.webp`
  await $`cwebp -quiet -q 90 ${ROOT}/frames/${name}-4-last.png -o ${ROOT}/end-${name}.webp`
}
const sheet = Array.from({ length: 12 }, (_, i) => Math.round((i * (outCount - 1)) / 11))
const tiles: string[] = []
for (const n of sheet) {
  const f = `${WORK}/sheet-${n}.png`
  await grab(`${ROOT}/opening-9x16.mp4`, n, f)
  tiles.push("-label", `${Math.round(n * msPerFrame)} ms`, f)
}
await $`magick montage ${tiles} -tile 6x2 -geometry 300x533+10+10 -background ${"#F6F4EE"} -font ${process.env.LABEL_FONT ?? "/System/Library/Fonts/Supplemental/Arial.ttf"} -pointsize 20 ${ROOT}/contact-sheet.png`

// --- Geometry of both files, in file px and percent.
const box = (b: { x: number; y: number; w: number; h: number }, W: number, H: number) => ({
  px: Object.fromEntries(Object.entries(b).map(([k, v]) => [k, +v.toFixed(1)])),
  pct: {
    x: +((100 * b.x) / W).toFixed(1),
    y: +((100 * b.y) / H).toFixed(1),
    w: +((100 * b.w) / W).toFixed(1),
    h: +((100 * b.h) / H).toFixed(1),
  },
})
const inPc = (x: number, y: number) => ({ x: (x - cropX) * pc.scale, y: (y - cropY) * pc.scale })
const inMobile = (x: number, y: number) => ({ x: mX + x * m, y: mY + y * m })
const point = (p: { x: number; y: number }, W: number, H: number) => ({
  px: { x: +p.x.toFixed(1), y: +p.y.toFixed(1) },
  pct: { x: +((100 * p.x) / W).toFixed(1), y: +((100 * p.y) / H).toFixed(1) },
})
const geometry = {
  "9x16": {
    size: [1080, 1920],
    pack: box({ x: mX + PACK.x * m, y: mY + PACK.y * m, w: PACK.w * m, h: PACK.h * m }, 1080, 1920),
    endPeak: point(inMobile(endPeak.x, endPeak.y), 1080, 1920),
    brightestFramePeak: point(inMobile(brightPeak.x, brightPeak.y), 1080, 1920),
    measuredEndPeak: await peak(`${ROOT}/frames/9x16-4-last.png`),
  },
  "4x5": {
    size: [1080, 1350],
    pack: box({ ...inPc(PACK.x, PACK.y), w: PACK.w * pc.scale, h: PACK.h * pc.scale }, 1080, 1350),
    endPeak: point(inPc(endPeak.x, endPeak.y), 1080, 1350),
    brightestFramePeak: point(inPc(brightPeak.x, brightPeak.y), 1080, 1350),
    measuredEndPeak: await peak(`${ROOT}/frames/4x5-4-last.png`),
  },
}
const report = {
  take,
  sourceTiming: {
    tearStart: t.tearStart,
    lightStart: t.lightStart,
    lightPeak: t.lightPeak,
    frames: t.frames,
  },
  anchors: anchors.map(([f, ms]) => ({ sourceFrame: f, outMs: Math.round(ms) })),
  output: {
    frames: outCount,
    durationMs: Math.round(outCount * msPerFrame),
    beats: Object.fromEntries(
      Object.entries(beats).map(([k, n]) => [k, { frame: n, ms: Math.round(n * msPerFrame) }]),
    ),
  },
  framing: { pc, mobile },
  css: {
    pcPack: {
      w: +(PACK.w * pc.scale * CSS_PER_PX.pc).toFixed(1),
      h: +(PACK.h * pc.scale * CSS_PER_PX.pc).toFixed(1),
    },
    mobilePack: {
      w: +(PACK.w * m * CSS_PER_PX.mobile).toFixed(1),
      h: +(PACK.h * m * CSS_PER_PX.mobile).toFixed(1),
    },
    pcPeakToCoinY: +((geometry["4x5"].endPeak.px.y - COIN.pc.y * 1350) * CSS_PER_PX.pc).toFixed(1),
    mobilePeakToCoinY: +(
      (geometry["9x16"].endPeak.px.y - COIN.mobile.y * 1920) *
      CSS_PER_PX.mobile
    ).toFixed(1),
  },
  geometry,
  encoded,
  sheetFrames: sheet,
}
writeFileSync(`${ROOT}/finish.json`, JSON.stringify(report, null, 2) + "\n")
console.log(JSON.stringify(report, null, 2))
