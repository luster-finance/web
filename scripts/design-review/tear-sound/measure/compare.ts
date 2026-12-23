// Measures what record.ts captured from Chrome and draws it: one picture per sound, the four movements on one scale.
// bun scripts/design-review/tear-sound/measure/compare.ts <folder of record.ts>
import { execFileSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { chromium } from "@playwright/test"

import { centroid, db, fft, lastLoud, mean, peakOf, spectrum } from "./analysis"

const folder = process.argv[2]
const sounds = { now: "今の音", a: "A 合成", b: "B 録音" }
const drags = {
  slow: "遅い 0.25幅/秒",
  normal: "ふつう 1.0幅/秒",
  fast: "速い 3.0幅/秒",
  stop: "途中で止める",
}
const screens = ["touch", "mouse"] as const
type Voice = { at: number; now: number; clock: number; asked: number; sample: number | "rip" }
type Take = {
  sampleRate: number
  zero: number
  load: number
  offset: number
  slip: number
  pictures: number[]
  log: Voice[]
  made: { type: string; now: number }[]
  frames: { now: number; phase: string }[]
  moves: { now: number; x: number }[]
}

function take(sound: string, drag: string, screen: string) {
  const file = join(folder, `recorded-${sound}-${drag}-${screen}`)
  const bytes = readFileSync(`${file}.wav`)
  const samples = new Float32Array(new Uint8Array(bytes.subarray(44)).buffer)
  return { samples, ...(JSON.parse(readFileSync(`${file}.json`, "utf8")) as Take) }
}

const rows: string[] = []
function measure(sound: string, drag: string, screen: string) {
  const it = take(sound, drag, screen)
  const { samples, sampleRate, zero, moves, frames, log, offset } = it
  const at = (now: number) => Math.round(((now - zero) / 1000) * sampleRate)
  const start = frames.find(({ phase }) => phase === "drag")!.now
  const opened = frames.find(({ now, phase }) => now > start && phase === "open")!.now
  const voices = log.filter(({ sample }) => sample !== undefined)
  const rip = voices.find(({ sample }) => sample === "rip")
  const end = rip ? (rip.at - offset) * 1000 : opened
  const tear = samples.slice(at(start), at(end))
  const bell = at(frames.find(({ phase }) => phase === "reveal")!.now)
  const all = samples.slice(at(start), bell)
  const made = it.made.filter(
    ({ now, type }) => now > start && now < opened && type === "createBufferSource",
  )
  const pause = moves.findIndex(({ now }, i) => i > 0 && (moves[i + 1]?.now ?? now) - now > 700)
  let tail = "-"
  if (drag === "stop" && pause > 0) {
    const from = at(moves[pause].now)
    const quiet = samples.slice(from, from + sampleRate * 0.9)
    tail = `${Math.round(((lastLoud(quiet) + 1) / sampleRate) * 1000)} ms`
  }
  let step = 0
  for (let i = 1; i < all.length; i++) step = Math.max(step, Math.abs(all[i] - all[i - 1]))
  // Only the first sound of each frame answers the movement. The others belong further along the same way.
  const delays = voices
    .filter(({ now }, i) => i === 0 || now - voices[i - 1].now > 3)
    .map(({ now, at: when }) => (when - offset) * 1000 - now)
  const picture = rip && it.pictures.find((ms) => ms + zero >= rip.now)
  const apart =
    picture === undefined ? "-" : `${((rip!.at - offset) * 1000 - zero - picture).toFixed(0)} ms`
  const late = voices.filter(({ asked, clock }) => asked < clock).length
  const seconds = (end - start) / 1000
  rows.push(
    [
      sounds[sound as keyof typeof sounds],
      drags[drag as keyof typeof drags],
      screen === "touch" ? "390 タッチ" : "1440 マウス",
      seconds.toFixed(2),
      (made.length / seconds).toFixed(1),
      db(peakOf(tear)).toFixed(1),
      db(peakOf(all)).toFixed(1),
      String(all.filter((v) => Math.abs(v) >= 1).length),
      centroid(spectrum(tear), sampleRate).toFixed(0),
      tail,
      step.toFixed(3),
      db(Math.abs(mean([...all]))).toFixed(0),
      delays.length ? `${mean(delays).toFixed(1)} / ${Math.max(...delays).toFixed(1)}` : "-",
      String(late),
      apart,
      it.slip.toFixed(0),
      it.load.toFixed(0),
    ].join(" | "),
  )
  return it
}

const width = 1200
const waveHeight = 90
const lightHeight = 150
const pixelsPerSecond = 200
const topHz = 16_000

/** Waveform over spectrogram as one RGB picture. Every take uses the same seconds, level and hertz. */
function picture({ samples, sampleRate }: ReturnType<typeof take>, start: number) {
  const pixels = Buffer.alloc(width * (waveHeight + lightHeight) * 3, 255)
  const dot = (x: number, y: number, [r, g, b]: number[]) => {
    const i = (y * width + x) * 3
    pixels[i] = r
    pixels[i + 1] = g
    pixels[i + 2] = b
  }
  const size = 1024
  for (let x = 0; x < width; x++) {
    const from = Math.round((start + x / pixelsPerSecond) * sampleRate)
    const column = samples.subarray(
      Math.max(0, from),
      Math.max(0, from + sampleRate / pixelsPerSecond),
    )
    const half = waveHeight / 2
    const reach = Math.min(half - 1, Math.round(peakOf(column) * 2 * half))
    for (let y = half - reach; y <= half + reach; y++) dot(x, y, [22, 20, 15])
    const re = new Float64Array(size)
    const im = new Float64Array(size)
    for (let i = 0; i < size; i++)
      re[i] = (samples[from + i - size / 2] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size))
    fft(re, im)
    for (let y = 0; y < lightHeight; y++) {
      const hz = ((lightHeight - y) / lightHeight) * topHz
      const bin = Math.round((hz * size) / sampleRate)
      const level = db(Math.hypot(re[bin], im[bin]) / (size / 4))
      const light = Math.min(1, Math.max(0, (level + 90) / 60))
      dot(x, waveHeight + y, [246 - light * 224, 244 - light * 204, 238 - light * 138])
    }
  }
  return execFileSync(
    "ffmpeg",
    [
      ...["-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24"],
      ...[
        "-s",
        `${width}x${waveHeight + lightHeight}`,
        "-i",
        "-",
        "-frames:v",
        "1",
        "-c:v",
        "png",
        "-f",
        "image2pipe",
        "-",
      ],
    ],
    { input: pixels, maxBuffer: 1 << 26 },
  ).toString("base64")
}

const browser = await chromium.launch({ channel: "chrome" })
for (const screen of screens)
  for (const [sound, name] of Object.entries(sounds)) {
    const panels = Object.entries(drags).map(([drag, label]) => {
      const it = measure(sound, drag, screen)
      const start = (it.frames.find(({ phase }) => phase === "drag")!.now - it.zero) / 1000 - 0.1
      return `<h2>${label}</h2><div><img src="data:image/png;base64,${picture(it, start)}"><b style="top:0">+0.5</b><b style="top:${waveHeight - 14}px">-0.5</b><b style="top:${waveHeight}px">16kHz</b><b style="top:${waveHeight + lightHeight - 14}px">0Hz</b></div>`
    })
    const seconds = Array.from(
      { length: width / pixelsPerSecond + 1 },
      (_, i) => `<i style="left:${i * pixelsPerSecond}px">${i}秒</i>`,
    )
    const page = await browser.newPage({ viewport: { width: 1320, height: 1220 } })
    await page.setContent(
      `<style>body{margin:20px 20px 20px 70px;font:14px sans-serif;color:#16140f;background:#fff}h1{font-size:18px;margin:0}h2{font-size:14px;margin:12px 0 4px}div{position:relative;width:${width}px}img{display:block;border:1px solid #e3dfd4}b,i{position:absolute;font:11px sans-serif;color:#6e6a60}b{right:calc(100% + 6px)}p{position:relative;height:16px;margin:2px 0}</style><h1>${name}（${screen === "touch" ? "390 タッチ" : "1440 マウス"}）波形とスペクトログラム（濃さは-90〜-30dB）</h1>${panels.join("")}<p>${seconds.join("")}</p>`,
    )
    await page.screenshot({ path: join(folder, `chart-${sound}-${screen}.png`), fullPage: true })
    await page.close()
  }
await browser.close()
const head =
  "音 | 操作 | 画面 | 剥がした秒 | 1秒あたりの音源 | 剥がす間の山dBFS | 裂きまで含む山dBFS | ±1.0の標本 | 重心Hz | 止めて-60dBFSまで | 隣の標本との最大差 | DC dBFS | 動きから最初の粒まで平均/最大ms | 間に合わなかった予約 | 裂きの音-画 | 音の時計の遅れms | 1分負荷"
writeFileSync(
  join(folder, "recorded.md"),
  [head, head.replace(/[^|]+/g, " --- "), ...rows].map((row) => `| ${row} |`).join("\n") + "\n",
)
console.log(rows.join("\n"))
