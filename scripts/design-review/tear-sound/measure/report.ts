// Measures materials A and B without a browser and writes a WAV per movement.
// bun scripts/design-review/tear-sound/measure/report.ts <output folder>
import { execFileSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { tearEngine, type Voice } from "../engine"
import { grainCount, type Material } from "../material"
import { recorded } from "../recorded"
import { synthesized } from "../synthesized"
import { band, centroid, db, lastLoud, mean, peakOf, spectrum } from "./analysis"
import { gestures, type Frame } from "./gestures"
import { addVoice, render, wav } from "./render"

const sampleRate = 48_000
const folder = process.argv[2]
mkdirSync(folder, { recursive: true })

function complete({ material, steps }: ReturnType<typeof synthesized>) {
  for (const _ of steps);
  return material
}
function sheet() {
  const file = join(import.meta.dir, "../recorded.m4a")
  const args = ["-v", "error", "-i", file, "-ac", "1", "-ar", `${sampleRate}`, "-f", "f32le", "-"]
  return new Float32Array(new Uint8Array(execFileSync("ffmpeg", args)).buffer)
}
const materials: Record<string, Material> = {
  a: complete(synthesized(sampleRate)),
  b: complete(recorded(sheet(), sampleRate)),
}

function run(frames: Frame[], seed: number) {
  const engine = tearEngine(grainCount, seed)
  return frames.map((frame) => ({ ...frame, voices: engine.move(frame.progress, frame.time) }))
}
const voicesOf = (frames: ReturnType<typeof run>) => frames.flatMap(({ voices }) => voices)
const isGrain = ({ sample }: Voice) => sample !== "rip"

/** Grains of one pop start within 30 ms. Counting pops needs the engine's own spacing, so count by distance. */
const seeds = Array.from({ length: 40 }, (_, i) => i + 1)
const speeds = { slow: 0.25, normal: 1, fast: 3 }
const lines: string[] = []
const say = (line: string) => {
  lines.push(line)
  console.log(line)
}

for (const [name, material] of Object.entries(materials)) {
  say(`## ${name.toUpperCase()}`)
  for (const [gesture, frames] of Object.entries(gestures)) {
    const list = frames()
    const played = run(list, 1)
    const out = render(voicesOf(played), material, list.at(-1)!.time / 1000 + 0.4)
    writeFileSync(join(folder, `calculated-${name}-${gesture}.wav`), wav(out, sampleRate))
  }

  for (const [label, speed] of Object.entries(speeds)) {
    // The drag only: up to the last frame before the closing rip.
    const frames = gestures[label as keyof typeof speeds]().filter(
      ({ progress }) => progress < 0.985,
    )
    const seconds = frames.at(-1)!.time / 1000
    const runs = seeds.map((seed) => voicesOf(run(frames, seed)).filter(isGrain))
    const peaks = runs.flat().map((voice) => {
      const out = new Float32Array(2000)
      addVoice(out, { ...voice, at: 0 }, material)
      return db(peakOf(out))
    })
    const mixes = runs.map((voices) => render(voices, material, seconds + 0.05))
    const joined = new Float32Array(mixes.reduce((total, mix) => total + mix.length, 0))
    mixes.reduce((at, mix) => (joined.set(mix, at), at + mix.length), 0)
    const power = spectrum(joined)
    const level = (from: number, to: number) => 10 * Math.log10(band(power, sampleRate, from, to))
    const lengths = runs.flat().map(({ length }) => length)
    say(
      `${label} ${speed} w/s: grains/s ${(runs.flat().length / runs.length / seconds).toFixed(1)}, grain peak mean ${mean(peaks).toFixed(1)} dBFS (${Math.min(...peaks).toFixed(1)}..${Math.max(...peaks).toFixed(1)}), mix peak ${db(peakOf(joined)).toFixed(1)} dBFS, centroid ${centroid(power, sampleRate).toFixed(0)} Hz, 500-900 Hz vs 1.5-9 kHz ${(level(500, 900) - level(1500, 9000)).toFixed(1)} dB, length ${Math.min(...lengths).toFixed(1)}..${Math.max(...lengths).toFixed(1)} ms, DC ${db(Math.abs(mean([...joined]))).toFixed(0)} dBFS`,
    )
  }

  // The finger stops dead at any point and speed.
  const tails = seeds.flatMap((seed) =>
    [0.25, 1, 3].map((speed) => {
      const frames: Frame[] = []
      const stopAt = (((0.3 + seed * 0.01) / speed) * 1000) as number
      for (let time = 0; time < stopAt + 200; time += 1000 / 60)
        frames.push({ time, progress: (Math.min(time, stopAt) * speed) / 1000 })
      const last = frames.find(({ time }) => time >= stopAt)!.time
      const out = render(voicesOf(run(frames, seed)), material, last / 1000 + 0.3)
      return ((lastLoud(out) + 1) / sampleRate) * 1000 - last
    }),
  )
  say(
    `stop to -60 dBFS: mean ${mean(tails).toFixed(0)} ms, worst ${Math.max(...tails).toFixed(0)} ms (limit 80)`,
  )

  const full = Object.values(gestures).flatMap((frames) =>
    seeds.map((seed) => {
      const list = frames()
      const voices = voicesOf(run(list, seed))
      return { voices, out: render(voices, material, list.at(-1)!.time / 1000 + 0.4) }
    }),
  )
  say(
    `whole opening: highest peak ${db(Math.max(...full.map(({ out }) => peakOf(out)))).toFixed(1)} dBFS, samples at full scale ${full.reduce((n, { out }) => n + out.filter((v) => Math.abs(v) >= 1).length, 0)}, rips per opening ${[...new Set(full.map(({ voices }) => voices.filter((v) => !isGrain(v)).length))].join("/")}`,
  )
  const edges = full.flatMap(({ voices }) =>
    voices.slice(0, 60).map((voice) => {
      const out = new Float32Array(Math.ceil((voice.length * sampleRate) / 1000) + 4)
      addVoice(out, { ...voice, at: 0 }, material)
      const end = lastLoud(out, 0)
      return Math.max(Math.abs(out[0]), Math.abs(out[end]))
    }),
  )
  say(`first and last sample of a sound: largest ${db(Math.max(...edges)).toFixed(0)} dBFS`)
  const ripPower = (from: number, to: number) =>
    centroid(spectrum(material.rip.slice(from * 48, to * 48), 1024), sampleRate).toFixed(0)
  say(`rip centroid: 0-40 ms ${ripPower(0, 40)} Hz, 160-200 ms ${ripPower(160, 200)} Hz`)
}

say("## Engine")
const backwards = seeds.map((seed) => {
  let furthest = 0
  let silent = 0
  for (const { progress, voices } of run(gestures.stop(), seed)) {
    if (progress <= furthest) silent += voices.length
    furthest = Math.max(furthest, progress)
  }
  return silent
})
say(`sounds asked for while stopped, going back or over torn film: ${Math.max(...backwards)}`)
const repeats = seeds.map((seed) => {
  const order = voicesOf(run(gestures.slow(), seed)).filter(isGrain)
  return order.filter((voice, i) =>
    order.slice(Math.max(0, i - 6), i).some((v) => v.sample === voice.sample),
  ).length
})
say(`same grain within the last 6: ${Math.max(...repeats)}`)
for (const [label] of Object.entries(speeds)) {
  // 0 = spread evenly over the frame, 1 = every sound at the same point of it.
  const starts = seeds.flatMap((seed) =>
    voicesOf(
      run(
        gestures[label as keyof typeof speeds]().filter((f) => f.progress < 0.985),
        seed,
      ),
    ).map((v) => v.at),
  )
  const angle = (ms: number) => (2 * Math.PI * 60 * ms) / 1000
  const strength = Math.hypot(
    mean(starts.map((t) => Math.cos(angle(t)))),
    mean(starts.map((t) => Math.sin(angle(t)))),
  )
  say(
    `60 Hz in the starts at ${label}: ${strength.toFixed(3)} (chance ${(1 / Math.sqrt(starts.length)).toFixed(3)})`,
  )
}
const waits = seeds.flatMap((seed) =>
  Object.values(gestures).flatMap((frames) =>
    run(frames(), seed).flatMap(({ time, voices }) => (voices[0] ? [voices[0].at - time] : [])),
  ),
)
say(
  `first sound after the frame that caused it: worst ${Math.max(...waits).toFixed(1)} ms (limit 21.7)`,
)
writeFileSync(join(folder, "calculated.txt"), `${lines.join("\n")}\n`)
