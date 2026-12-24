// Turns the recordings into things to play: a pitched note, a hit, a coin.
import { seededRandom } from "../../src/edition/pack-opening/tear-sound/engine"
import { filter, peakOf, rate, readWave, type Stereo } from "./dsp"
import type { Source } from "./sources"

const names = { C: 0, Cs: 1, D: 2, Ds: 3, E: 4, F: 5, Fs: 6, G: 7, Gs: 8, A: 9, As: 10, B: 11 }
/** "Fs4" is the F sharp above middle C, 66. */
export function pitch(note: string) {
  const [, name, octave] = /^([A-G]s?)(\d)$/.exec(note) ?? []
  if (!name) throw new Error(`Not a note: ${note}`)
  return names[name as keyof typeof names] + 12 * (Number(octave) + 1)
}

export type Family =
  | "trumpet"
  | "trumpetShort"
  | "trombone"
  | "horn"
  | "tuba"
  | "viola"
  | "violin"
  | "harp"
  | "glock"
  | "bell"
/** How far (cents) the recordings of a family are from 440 Hz tuning. */
const tuning: Partial<Record<Family, number>> = { harp: -10, glock: 12, trumpetShort: 9 }

type Sample = { signal: Stereo; attack: number }

/** Drops what comes before the attack, and evens out how loud the recording is. `attack` is where it peaks (samples). */
function prepare(signal: Stereo, loudness: "peak" | "body"): Sample {
  const mono = signal[0].map((value, i) => (value + signal[1][i]!) / 2)
  const peak = mono.reduce((most, value) => Math.max(most, Math.abs(value)), 0)
  const onset = Math.max(
    0,
    mono.findIndex((value) => Math.abs(value) > peak * 0.06) - Math.round(0.002 * rate),
  )
  const body = mono.subarray(onset, onset + Math.round(0.6 * rate))
  const energy = Math.sqrt(body.reduce((sum, value) => sum + value * value, 0) / body.length)
  const gain = loudness === "peak" ? 1 / peakOf(signal) : 0.2 / energy
  const early = mono.subarray(onset, onset + Math.round(0.12 * rate))
  const attack = early.reduce(
    (best, value, i) => (Math.abs(value) > Math.abs(early[best]!) ? i : best),
    0,
  )
  return {
    signal: signal.map((side) => side.slice(onset).map((value) => value * gain)) as Stereo,
    attack,
  }
}

export type Playing = {
  /** Seconds. A note starts here, a hit peaks here. */
  at: number
  gain: number
  /** -1 is left, 1 is right. */
  pan?: number
  /** Playback speed. */
  speed?: number
  /** Seconds until the release begins. Without it the recording rings out. */
  hold?: number
  release?: number
  /** Seconds to rise from silence. */
  rise?: number
  /** Seconds into the recording to start from. */
  from?: number
}

/** Mixes one recording into `bus`. */
function mix(bus: Stereo, { signal }: Sample, start: number, playing: Playing) {
  const {
    gain,
    pan = 0,
    speed = 1,
    hold = Infinity,
    release = 0.12,
    rise = 0.001,
    from = 0,
  } = playing
  const angle = ((pan + 1) * Math.PI) / 4
  const sides = [Math.cos(angle) * Math.SQRT2 * gain, Math.sin(angle) * Math.SQRT2 * gain]
  const first = Math.ceil(start * rate)
  for (let i = Math.max(0, first); i < bus[0].length; i++) {
    const age = i / rate - start
    const position = Math.max(0, (from + age * speed) * rate)
    const index = Math.floor(position)
    if (index + 2 >= signal[0].length || age > hold + release) break
    const edge = Math.min(1, age / rise) * (age > hold ? (1 - (age - hold) / release) ** 2 : 1)
    const t = position - index
    for (const side of [0, 1] as const) {
      const from = signal[side]
      // Four points, so that a shifted note keeps its high end.
      const [a, b, c, d] = [
        from[Math.max(0, index - 1)]!,
        from[index]!,
        from[index + 1]!,
        from[index + 2]!,
      ]
      const value =
        b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)))
      bus[side][i]! += value * edge * sides[side]!
    }
  }
}

/** Where each coin of the recording lands (s), and how long it rings before the next one. */
const landings = [
  [0.8226, 0.058],
  [0.8832, 0.14],
  [1.0312, 0.145],
  [1.1836, 0.024],
  [1.2097, 0.17],
  [1.3882, 0.04],
  [1.4303, 0.15],
  [1.59, 0.06],
  [1.6524, 0.2],
] as const
/** A coin does not sound again until this many others have. */
const repeatAfter = 6

export function orchestra(files: Record<Source, Uint8Array>, seed: number) {
  const random = seededRandom(seed)
  const loaded = new Map<Source, Sample>()
  const pitched = (Object.keys(files) as Source[]).flatMap((source) => {
    const [, family, note] = /^([a-z]+(?:Short)?)([A-G]s?\d)$/.exec(source) ?? []
    return family && note ? [{ source, family: family as Family, pitch: pitch(note) }] : []
  })
  const load = (source: Source, loudness: "peak" | "body") => {
    let sample = loaded.get(source)
    if (!sample) loaded.set(source, (sample = prepare(readWave(files[source]), loudness)))
    return sample
  }

  // The floor under the coins is wood. Without its knock what is left is the metal.
  const metal = filter(filter(readWave(files.coins), "high", 2600), "high", 2600)
  const coins = landings.map(([at, length]) => {
    const cut = (side: Float64Array) =>
      side
        .slice(Math.round((at - 0.001) * rate), Math.round((at + length) * rate))
        .map((value, i, all) => value * Math.min(1, i / 30, ((all.length - i) / all.length) * 1.6))
    const signal: Stereo = [cut(metal[0]), cut(metal[1])]
    const peak = peakOf(signal)
    return { signal: signal.map((side) => side.map((value) => value / peak)) as Stereo, attack: 0 }
  })
  let recent: number[] = []

  return {
    random,
    between: (from: number, to: number) => from + (to - from) * random(),
    /** A note of an instrument, from its recording nearest in pitch. `detune` is in cents. */
    note: (bus: Stereo, family: Family, midi: number, playing: Playing, detune = 0) => {
      const nearest = pitched
        .filter((one) => one.family === family)
        .reduce((best, one) =>
          Math.abs(one.pitch - midi) < Math.abs(best.pitch - midi) ? one : best,
        )
      const speed = 2 ** ((midi - nearest.pitch + (detune - (tuning[family] ?? 0)) / 100) / 12)
      mix(bus, load(nearest.source, "body"), playing.at, { ...playing, speed })
    },
    /** An unpitched recording whose peak falls on `at`. */
    hit: (bus: Stereo, source: Source, playing: Playing) => {
      const sample = load(source, "peak")
      const lead = playing.from === undefined ? sample.attack / rate / (playing.speed ?? 1) : 0
      mix(bus, sample, playing.at - lead, playing)
    },
    /** One coin landing. Slowed down, a small coin sounds like a heavier one. */
    coin: (bus: Stereo, playing: Playing) => {
      let index: number
      do index = Math.floor(random() * coins.length)
      while (recent.includes(index))
      recent = [...recent, index].slice(-repeatAfter)
      mix(bus, coins[index]!, playing.at, playing)
    },
  }
}
export type Orchestra = ReturnType<typeof orchestra>
