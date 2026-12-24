// Renders src/edition/pack-opening/reveal-sound/<tier>.m4a from the recordings in sources.ts and the score.
//   bun scripts/reveal-sound/render.ts <folder for the recordings> [<folder for WAV copies and measurements>]
// It needs ffmpeg. The recordings are fetched once and checked, and stay out of the repository.
import { execFileSync } from "node:child_process"
import { mkdirSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { fanfares } from "../../src/edition/pack-opening/fanfare"
import { leadIn, markerLevel } from "../../src/edition/pack-opening/reveal-sound/file"
import { tiers, type TierId } from "../../src/gacha/prizes"
import { decibels, filter, level, limit, loudest, peakOf, rate, type Stereo } from "./dsp"
import { perform, quietStart, type Slam } from "./score"
import { recordings } from "./sources"

/** How loud the loudest 400 ms of each tier is (LUFS). */
const loudness = { common: -17, scarce: -16, rare: -14.5, grail: -13 } satisfies Record<
  TierId,
  number
>
/** AAC adds a little to the peaks. The files have to stay under -3 dBFS. */
const ceiling = decibels(-3.8)
/** Beside the closing rip, which reaches at most -4 dBFS with the grains around it, this still fits under -3 dBFS. */
const besideTheRip = decibels(-23.5)
const bitrate = "128k"

const [folder, copies] = process.argv.slice(2)
if (!folder)
  throw new Error(
    "Usage: bun scripts/reveal-sound/render.ts <folder for the recordings> [<folder for WAV copies>]",
  )
const files = await recordings(folder)
if (copies) mkdirSync(copies, { recursive: true })

const shape = (signal: Stereo, gain: (seconds: number) => number) =>
  signal.map((side) => side.map((value, i) => value * gain(i / rate))) as Stereo

/** How loud (RMS, dBFS) the 200 ms after each hit are. The second hit of a Grail is the loudest moment of all. */
const blows = {
  common: [-17.5],
  scarce: [-16.3],
  rare: [-15.4],
  grail: [-14.6, -12.4],
} satisfies Record<TierId, number[]>
/** How far (LU) the music stays behind the loudness of its tier, which the hit reaches. */
const behind = { common: 2, scarce: 1.8, rare: 2.2, grail: 1.1 } satisfies Record<TierId, number>
/** How much louder than the rest of the music, in the band above 4 kHz where they are, the coins are played. */
const coinGain = { common: 0.5, scarce: 0.6, rare: 0.9, grail: 1.15 } satisfies Record<
  TierId,
  number
>

const over = (t: number, from: number, to: number) =>
  Math.min(1, Math.max(0, (t - from) / (to - from)))

/** The hits get all of the room. What surrounds them stays under, so the slam is the peak. */
function headroom(hits: readonly number[], seconds: number) {
  const rest = decibels(-2.4)
  return Math.max(
    ...hits.map((ms) => {
      const t = seconds - ms / 1000
      return rest + (1 - rest) * over(t, -0.02, -0.01) * (1 - over(t, 0.012, 0.03))
    }),
  )
}

function blowOf(signal: Stereo, at: number) {
  const [from, to] = [Math.round(at * rate), Math.round((at + 0.2) * rate)]
  const energy = signal.reduce(
    (sum, side) => sum + side.subarray(from, to).reduce((all, value) => all + value * value, 0),
    0,
  )
  return level(Math.sqrt(energy / (2 * (to - from))))
}

/** Presses the drums of a hit together until its first 200 ms are as loud as `loud`, whatever its peak. */
function press({ at, drums, metal }: Slam, loud: number): Stereo {
  const envelope = (t: number) =>
    over(t, at - 0.012, at - 0.002) * (1 - 0.72 * over(t, at + 0.16, at + 0.38))
  const peak = peakOf(drums)
  const clean = 0.5 / peakOf(metal)
  const made = (drive: number) =>
    limit(
      shape(
        drums.map((side, s) =>
          side.map((value, i) => 0.8 * Math.tanh((value / peak) * drive) + metal[s]![i]! * clean),
        ) as Stereo,
        envelope,
      ),
      1,
    ).map((side) => side.map((value) => value * ceiling * 0.97)) as Stereo
  let [low, high] = [0.3, 12]
  for (let i = 0; i < 9; i++) {
    const middle = Math.sqrt(low * high)
    if (blowOf(made(middle), at) < loud) low = middle
    else high = middle
  }
  return made(high)
}

function master(tier: TierId): Stereo {
  const { hush, hits, end } = fanfares[tier]
  const { climb, slams, music, coins } = perform(files, tier)
  const stop = hush / 1000
  const hit = hits[0] / 1000
  const seconds = end / 1000 + 0.4
  const fade = (t: number) => Math.min(1, Math.max(0, (seconds - t) / 0.5)) ** 1.5
  const gate = shape(climb, (t) => Math.max(0, Math.min(1, (stop + 0.02 - t) / 0.03)))
  const pressed = slams.map((slam, i) => press(slam, blows[tier][i]!))
  // For a quarter of a second a hit has the room to itself.
  const aside = (t: number) =>
    Math.min(
      ...hits.map((ms) => {
        const age = t - ms / 1000
        return age < -0.012 ? 1 : decibels(-11 * (1 - over(age, 0.2, 0.34)))
      }),
    )
  // The coins own what is above 4 kHz.
  const dull = filter(music, "low", 4200)
  const quiet = music.map((side, s) =>
    side.map((value, i) => 0.4 * value + 0.6 * dull[s]![i]!),
  ) as Stereo
  const open = shape(
    quiet.map((side, s) =>
      side.map((value, i) => value + coins[s]![i]! * coinGain[tier]),
    ) as Stereo,
    (t) => (t < hit - 0.012 ? 0 : aside(t)),
  )

  function at(gain: number) {
    const before = limit(
      shape(gate, () => gain * 1.1),
      ceiling * decibels(-3.5),
    )
    const all = before.map((side, s) =>
      side.map((value, i) => value + open[s]![i]! * gain),
    ) as Stereo
    const start = all.map((side) =>
      side.subarray(0, Math.round((quietStart - 0.03) * rate)),
    ) as Stereo
    const calm = Math.min(2, besideTheRip / peakOf(start))
    return shape(
      all,
      (t) =>
        fade(t) *
        (calm + (1 - calm) * over(t, quietStart - 0.03, quietStart + (calm > 1 ? 0.37 : 0))),
    )
  }
  const room = (t: number) => ceiling * headroom(hits, t)
  const finished = (gain: number) => {
    const rest = at(gain)
    const all = rest.map((side, s) =>
      side.map((value, i) => value + pressed.reduce((sum, one) => sum + one[s]![i]!, 0)),
    ) as Stereo
    const level = limit(
      shape(all, (t) => 1 / room(t)),
      1,
    )
    return shape(level, room)
  }
  // What follows the hits is as loud as the tier asks. The hits have their own measure.
  const wanted = loudness[tier] - behind[tier]
  const between = (signal: Stereo) => shape(signal, (t) => (aside(t) > 0.99 ? 1 : 0))
  let low = -30
  let high = 24
  for (let i = 0; i < 9; i++) {
    const middle = (low + high) / 2
    if (loudest(between(finished(decibels(middle)))).lufs < wanted) low = middle
    else high = middle
  }
  return finished(decibels((low + high) / 2))
}

function wave(signal: Stereo) {
  const bytes = Buffer.alloc(44 + signal[0].length * 8)
  bytes.write("RIFF", 0)
  bytes.writeUInt32LE(bytes.length - 8, 4)
  bytes.write("WAVEfmt ", 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(3, 20)
  bytes.writeUInt16LE(2, 22)
  bytes.writeUInt32LE(rate, 24)
  bytes.writeUInt32LE(rate * 8, 28)
  bytes.writeUInt16LE(8, 32)
  bytes.writeUInt16LE(32, 34)
  bytes.write("data", 36)
  bytes.writeUInt32LE(bytes.length - 44, 40)
  signal[0].forEach((value, i) => {
    bytes.writeFloatLE(value, 44 + i * 8)
    bytes.writeFloatLE(signal[1][i]!, 48 + i * 8)
  })
  return bytes
}
const ffmpeg = (args: string[], input?: Uint8Array) =>
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], {
    input,
    maxBuffer: 2 ** 28,
  })

const report = tiers.map(({ id }) => {
  const music = master(id)
  const lead = Math.round(leadIn * rate)
  const sheet = music.map((side) => {
    const whole = new Float64Array(lead + side.length)
    whole.set(side, lead)
    whole[0] = whole[1] = markerLevel
    return whole
  }) as Stereo
  const target = fileURLToPath(
    new URL(`../../src/edition/pack-opening/reveal-sound/${id}.m4a`, import.meta.url),
  )
  ffmpeg(
    [
      "-i",
      "pipe:0",
      "-c:a",
      "aac",
      "-b:a",
      bitrate,
      "-map_metadata",
      "-1",
      "-fflags",
      "+bitexact",
      "-flags:a",
      "+bitexact",
      "-movflags",
      "+faststart",
      target,
    ],
    wave(sheet),
  )
  // Measured on what a decoder makes of the file, from the marker on, the way the page plays it.
  const pcm = ffmpeg(["-i", target, "-f", "f32le", "-ac", "2", "-ar", String(rate), "pipe:1"])
  const values = new Float32Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.length))
  const marker = values.findIndex((value) => Math.abs(value) > markerLevel / 2) >> 1
  const played = [0, 1].map((side) =>
    Float64Array.from(
      { length: values.length / 2 - marker - lead },
      (_, i) => values[(marker + lead + i) * 2 + side]!,
    ),
  ) as Stereo
  if (copies) writeFileSync(join(copies, `${id}.wav`), wave(played))
  return { tier: id, bytes: statSync(target).size, marker, ...measure(id, played) }
})

function measure(tier: TierId, signal: Stereo) {
  const { hits, hush } = fanfares[tier]
  const mono = signal[0].map((value, i) => (value + signal[1][i]!) / 2)
  const top = (from: number, to: number) => {
    let best = 0
    let at = 0
    for (
      let i = Math.max(0, Math.round(from * rate));
      i < Math.min(signal[0].length, to * rate);
      i++
    ) {
      const value = Math.max(Math.abs(signal[0][i]!), Math.abs(signal[1][i]!))
      if (value > best) [best, at] = [value, i / rate]
    }
    return { dBFS: Number(level(best).toFixed(2)), ms: Number((at * 1000).toFixed(1)) }
  }
  const seconds = signal[0].length / rate
  // The middle of the 10 ms with the most energy around each hit.
  const strongest = hits.map((ms) => {
    let most = 0
    let at = 0
    for (let i = Math.round((ms / 1000 - 0.1) * rate); i < (ms / 1000 + 0.3) * rate; i += 22) {
      let energy = 0
      for (let j = i; j < i + 441; j++) energy += mono[j]! ** 2
      if (energy > most) [most, at] = [energy, (i + 220) / rate]
    }
    return Number((at * 1000 - ms).toFixed(1))
  })
  let quietFrom = hush / 1000
  while (top(quietFrom, quietFrom + 0.001).dBFS > -60) quietFrom += 0.001
  const { lufs, start } = loudest(signal)
  return {
    peak: top(0, seconds),
    clipped: signal.reduce(
      (n, side) => n + side.filter((value) => Math.abs(value) >= 0.999).length,
      0,
    ),
    lufs: Number(lufs.toFixed(2)),
    lufsAt: Number((start * 1000).toFixed(0)),
    monoPeak: Number(level(mono.reduce((p, v) => Math.max(p, Math.abs(v)), 0)).toFixed(2)),
    monoLufs: Number(loudest([mono, mono]).lufs.toFixed(2)),
    hits: hits.map((ms) => top(ms / 1000 - 0.05, ms / 1000 + 0.15)),
    energyPeakFromHit: strongest,
    start: top(0, quietStart - 0.03).dBFS,
    climb: top(0, hush / 1000).dBFS,
    silentFrom: Math.round(quietFrom * 1000),
    hush: top(quietFrom + 0.005, hits[0] / 1000 - 0.05).dBFS,
    tail: top(seconds - 0.05, seconds).dBFS,
  }
}
console.log(JSON.stringify(report, null, 1))
const total = report.reduce((sum, { bytes }) => sum + bytes, 0)
if (total > 500_000 || report.some(({ bytes, peak }) => bytes > 200_000 || peak.dBFS > -3))
  throw new Error("A file is too large or too loud")
if (copies) writeFileSync(join(copies, "measurements.json"), JSON.stringify(report, null, 2))
