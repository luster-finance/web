// Cuts the recorded grains of material B out of the CC0 recordings listed in SOURCES.md and packs them into one file.
// bun scripts/design-review/tear-sound/measure/build-recorded.ts <folder with the recordings>
import { execFileSync } from "node:child_process"
import { join } from "node:path"

import { seededRandom } from "../engine"
import {
  biquad,
  dim,
  grainCount,
  grainSeconds,
  ripBreaks,
  ripSeconds,
  scaleToPeak,
} from "../material"
import { markerSeconds, slotSeconds } from "../recorded"
import { db, peakOf } from "./analysis"
import { wav } from "./render"

const sampleRate = 44_100
const folder = process.argv[2]
const output = join(import.meta.dir, "../recorded.m4a")

/** Grains to take from each recording. The packet is the closest to the pack, the foil adds its brightness. */
const sources = [
  { file: "fsd-248039.wav", grains: 16 },
  { file: "fsd-337520.wav", grains: 8 },
  { file: "fsd-337524.wav", grains: 8 },
]

function read(file: string) {
  const bytes = execFileSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-i",
      join(folder, file),
      "-ac",
      "1",
      "-ar",
      `${sampleRate}`,
      "-f",
      "f32le",
      "-",
    ],
    { maxBuffer: 1 << 28 },
  )
  const samples = new Float32Array(new Uint8Array(bytes).buffer)
  // The first takes out the hum of the room, the second leaves the body of the foil 12 dB under the crinkle,
  // the third brings the brightness of the recordings together with material A.
  return samples
    .map(biquad("highpass", 450, 0.71, sampleRate))
    .map(biquad("highpass", 1900, 0.71, sampleRate))
    .map(biquad("lowpass", 12_000, 0.71, sampleRate))
}

const loudest = (samples: Float32Array, from: number, to: number) =>
  peakOf(samples.subarray(Math.max(0, from), Math.max(0, to)))

/** The sharpest breaks: a peak that stands out from the 12 ms before it. */
function breaks(samples: Float32Array, count: number) {
  const ms = sampleRate / 1000
  const found = []
  const quiet = decibelsAt(samples, 0.2)
  for (
    let start = Math.round(20 * ms);
    start < samples.length - grainSeconds * sampleRate;
    start += ms
  ) {
    const from = Math.round(start)
    const peak = loudest(samples, from, from + Math.round(ms))
    const before = loudest(samples, from - Math.round(12 * ms), from - Math.round(ms * 0.5))
    if (peak < quiet * 8 || peak < before * 2) continue
    let onset = from
    while (Math.abs(samples[onset]) < peak * 0.25) onset++
    found.push({ onset: onset - Math.round(0.2 * ms), sharpness: peak / before, peak })
  }
  const chosen: typeof found = []
  for (const item of [...found].sort((a, b) => b.sharpness - a.sharpness)) {
    if (chosen.length === count) break
    if (chosen.every(({ onset }) => Math.abs(onset - item.onset) > grainSeconds * sampleRate))
      chosen.push(item)
  }
  return chosen
}

/** The level that this share of the milliseconds stays under. */
function decibelsAt(samples: Float32Array, share: number) {
  const step = Math.round(sampleRate / 1000)
  const levels = Array.from({ length: Math.floor(samples.length / step) }, (_, i) =>
    peakOf(samples.subarray(i * step, (i + 1) * step)),
  )
  return levels.sort((a, b) => a - b)[Math.floor(levels.length * share)]
}

const grains = sources.flatMap(({ file, grains: count }) => {
  const samples = read(file)
  const found = breaks(samples, count)
  console.log(
    file,
    `${found.length} of ${count}`,
    found
      .map(
        ({ onset, sharpness, peak }) =>
          `${(onset / sampleRate).toFixed(3)}s +${db(sharpness).toFixed(0)}dB ${db(peak).toFixed(0)}dBFS`,
      )
      .join(", "),
  )
  return found.map(({ onset }) =>
    scaleToPeak(samples.slice(onset, onset + Math.round(grainSeconds * sampleRate))),
  )
})
if (grains.length !== grainCount) throw new Error(`Found ${grains.length} grains`)

/** No recording tears for 200 ms without a gap, so the closing rip is these grains laid close, then further apart. */
function closingRip() {
  const random = seededRandom(198)
  const samples = new Float32Array(Math.round(ripSeconds * sampleRate))
  for (const { at, level } of ripBreaks(random)) {
    const grain = grains[Math.floor(random() * grains.length)]
    const start = Math.round(at * sampleRate)
    grain.forEach((value, i) => {
      if (start + i < samples.length) samples[start + i] += value * level
    })
  }
  return dim(samples, sampleRate, [16_000, 5000, 2200])
}

const slot = Math.round(slotSeconds * sampleRate)
const marker = Math.round(markerSeconds * sampleRate)
const rip = scaleToPeak(closingRip())
const sheet = new Float32Array(marker + slot * (grainCount + 1) + rip.length + slot)
sheet.fill(0.8, marker, marker + 8)
sheet.fill(-0.8, marker + 8, marker + 16)
grains.forEach((grain, i) =>
  sheet.set(
    grain.map((v) => v * 0.8),
    marker + slot * (i + 1),
  ),
)
sheet.set(
  rip.map((v) => v * 0.8),
  marker + slot * (grainCount + 1),
)
execFileSync(
  "ffmpeg",
  [
    "-v",
    "error",
    "-y",
    "-i",
    "-",
    "-map_metadata",
    "-1",
    "-c:a",
    "aac_at",
    "-b:a",
    "128k",
    "-movflags",
    "+faststart",
    output,
  ],
  { input: wav(sheet, sampleRate) },
)
console.log(output, Bun.file(output).size, "bytes")
