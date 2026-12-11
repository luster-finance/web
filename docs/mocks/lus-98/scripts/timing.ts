// Measures the beats of a 9:16 take from per-frame luma on a 270x480 grid (4 master px per cell):
// tear start: the top seal (master y 430-560 across the pack) first differs from frame 0 by more than 2 levels;
// light start: after the tear starts, the first of three frames in a row whose mean luma each rise by 0.5 levels or
// more (pixel thresholds do not work: frame 0 has white foil highlights and the background drifts during the tear);
// light peak: the frame with the highest mean luma.
// Usage: bun run docs/mocks/lus-98/scripts/timing.ts <video.mp4>   (prints JSON; frames at the take's 24 fps)
import { $ } from "bun"

const GW = 270
const GH = 480
type Region = { x0: number; x1: number; y0: number; y1: number }
const SEAL: Region = { x0: 250, x1: 830, y0: 430, y1: 560 }

export async function lumaFrames(file: string): Promise<Uint8Array[]> {
  const raw = new Uint8Array(
    await $`ffmpeg -v error -i ${file} -vf ${`scale=${GW}:${GH}:flags=area,format=gray`} -f rawvideo -`.arrayBuffer(),
  )
  const n = raw.length / (GW * GH)
  return Array.from({ length: n }, (_, i) => raw.subarray(i * GW * GH, (i + 1) * GW * GH))
}

function cells(r: Region, f: (i: number) => void) {
  for (let y = Math.floor(r.y0 / 4); y < Math.ceil(r.y1 / 4); y++)
    for (let x = Math.floor(r.x0 / 4); x < Math.ceil(r.x1 / 4); x++) f(y * GW + x)
}
const meanAbsDiff = (a: Uint8Array, b: Uint8Array, r: Region) => {
  let s = 0
  let n = 0
  cells(r, (i) => ((s += Math.abs(a[i]! - b[i]!)), n++))
  return s / n
}
const mean = (a: Uint8Array) => a.reduce((s, v) => s + v, 0) / a.length

export async function timing(file: string, fps = 24) {
  const frames = await lumaFrames(file)
  const f0 = frames[0]!
  const seal = frames.map((f) => meanAbsDiff(f, f0, SEAL))
  const luma = frames.map(mean)
  const tear = seal.findIndex((v) => v > 2)
  const rise = (i: number) => luma[i]! - luma[i - 1]! >= 0.5
  const light = luma.findIndex((_, i) => i > tear && rise(i) && rise(i + 1) && rise(i + 2)) - 1
  const peak = luma.indexOf(Math.max(...luma))
  const ms = (i: number) => Math.round((i * 1000) / fps)
  return {
    frames: frames.length,
    tearStart: { frame: tear, ms: ms(tear) },
    lightStart: { frame: light, ms: ms(light) },
    lightPeak: { frame: peak, ms: ms(peak), meanLuma: +luma[peak]!.toFixed(1) },
    curve: frames.map((_, i) => [i, +seal[i]!.toFixed(1), +luma[i]!.toFixed(1)]),
  }
}

if (import.meta.main) {
  const t = await timing(process.argv[2]!)
  console.log(JSON.stringify({ ...t, curve: undefined }, null, 2))
  if (process.argv[3] === "--curve") for (const c of t.curve) console.log(c.join("\t"))
}
