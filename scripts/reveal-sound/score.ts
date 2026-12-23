// The music and the noise of a reveal. The melody is our own: each tier plays more of it than the one below.
// Times come from the table the picture follows, so what is written here is only what happens between them.
import { fanfares, soundTail, type Fanfare } from "../../src/edition/pack-opening/fanfare"
import { seededRandom } from "../../src/edition/pack-opening/tear-sound/engine"
import type { TierId } from "../../src/gacha/prizes"
import { bell, filter, hall, rate, silence, type Stereo } from "./dsp"
import { orchestra, pitch, type Family, type Orchestra } from "./instruments"
import type { Source } from "./sources"

/** The rip still sounds under the start, so the start stays this long (s) under what fits beside it. */
export const quietStart = 0.5
const ranks = { common: 1, scarce: 2, rare: 3, grail: 4 } satisfies Record<TierId, number>

type Bus = { dry: Stereo; wet: Stereo }
/** One hit, apart from everything around it: `drums` can be pressed together, `metal` stays clean. */
export type Slam = { at: number; drums: Stereo; metal: Stereo }
type Chord = { bass: string; low: string[]; high: string[] }

const major = (root: "D" | "E" | "G" | "A" | "Bm" | "A6"): Chord =>
  ({
    D: { bass: "D2", low: ["D3", "A3"], high: ["D4", "Fs4", "A4"] },
    G: { bass: "G2", low: ["D3", "B3"], high: ["D4", "G4", "B4"] },
    Bm: { bass: "B2", low: ["Fs3", "B3"], high: ["D4", "Fs4", "A4"] },
    E: { bass: "E2", low: ["E3", "B3"], high: ["E4", "Gs4", "B4"] },
    A: { bass: "A2", low: ["E3", "A3"], high: ["E4", "A4", "Cs5"] },
    A6: { bass: "A2", low: ["Fs3", "A3"], high: ["E4", "A4", "Cs5"] },
  })[root]

/** The brass plays `melody` over `chord`. `power` is 1 for the first hit of a Rare. */
function brass(
  { note, between }: Orchestra,
  { dry, wet }: Bus,
  at: number,
  hold: number,
  melody: string,
  chord: Chord,
  power: number,
) {
  const release = hold > 0.4 ? 0.34 : 0.09
  const play = (family: Family, name: string, gain: number, pan: number, longest = Infinity) => {
    const playing = {
      at: at + between(0, 0.006),
      gain: gain * power,
      pan,
      hold: Math.min(hold, longest),
      release,
    }
    note(dry, family, pitch(name), playing, between(-4, 4))
    note(wet, family, pitch(name), { ...playing, gain: playing.gain * 0.5 }, between(-4, 4))
  }
  play("trumpet", melody, 0.44, 0.08)
  play("trumpetShort", melody, 0.3, -0.05, 0.3)
  // Bells an octave up carry the tune on a speaker that has no low end.
  play("glock", melody, 0.05, 0.1)
  for (const [i, name] of chord.high.entries()) {
    play("trumpet", name, 0.13, [-0.45, 0.4, -0.2][i]!)
    play("horn", name, 0.12, [0.5, -0.55, 0.35][i]!)
  }
  for (const [i, name] of chord.low.entries()) {
    play("trombone", name, 0.24, i ? 0.35 : -0.3, 0.4)
    play("horn", name, 0.2, i ? -0.4 : 0.45)
    play("trumpet", name, 0.07, i ? 0.6 : -0.6)
  }
  play("tuba", chord.bass, 0.22, 0)
}

/** A wide string section, two players to a part. It is what makes the Grail sound like a choir behind the brass. */
function strings(
  { note, between }: Orchestra,
  { dry, wet }: Bus,
  at: number,
  hold: number,
  parts: [Family, string][],
  power: number,
) {
  for (const [family, name] of parts)
    for (const side of [-1, 1]) {
      const playing = {
        at: at + between(0, 0.012),
        gain: 0.1 * power,
        pan: side * between(0.35, 0.95),
        hold,
        release: 0.7,
        rise: 0.05,
        from: between(0.05, 0.9),
      }
      note(dry, family, pitch(name), playing, side * between(4, 9))
      note(wet, family, pitch(name), playing, side * between(4, 9))
    }
}

/** The slam. The deep drums give it weight, the big hand drum and the tone below are what a phone can still play. */
function slam(
  players: Orchestra,
  seconds: number,
  at: number,
  tuned: Source,
  power: number,
  rank: number,
): Slam {
  const { hit, random } = players
  const bus: Bus = { dry: silence(seconds), wet: silence(seconds) }
  const metal = silence(seconds)
  hit(bus.dry, "bassDrum", { at, gain: 0.5, hold: 0.9, release: 0.8 })
  hit(bus.dry, "greatDrum", { at, gain: 0.9, pan: -0.1 })
  hit(bus.dry, "greatDrumSticks", { at, gain: 0.65, pan: 0.2, speed: 1.35 })
  hit(bus.dry, "greatDrumSticks", { at, gain: 0.45, pan: -0.25, speed: 1.9 })
  hit(bus.dry, "concertDrum", { at, gain: 0.45 })
  hit(bus.dry, tuned, { at, gain: 0.4, speed: tuned === "timpaniE" ? 0.971 : 1.03 })
  hit(bus.wet, "greatDrum", { at, gain: 0.5 })
  hit(bus.wet, tuned, { at, gain: 0.35 })

  // The body: a fast fall to a note of the chord that a phone can still play, and the crack of the blow at 2 to 5 kHz.
  const floor = tuned === "timpaniE" ? 329.63 : 369.99
  let phase = 0
  const crack = silence(seconds)
  for (let i = 0; i < 0.3 * rate; i++) {
    const age = i / rate
    phase += (2 * Math.PI * (floor + 300 * Math.exp(-age / 0.03))) / rate
    const value =
      Math.tanh(2.4 * Math.sin(phase)) * Math.exp(-age / 0.13) * Math.min(1, age / 0.0012)
    const index = Math.round(at * rate) + i
    for (const side of [0, 1] as const)
      if (index < bus.dry[side].length) {
        bus.dry[side][index]! += value * 0.55
        crack[side][index] = (random() * 2 - 1) * Math.exp(-age / 0.035) * Math.min(1, age / 0.001)
      }
  }
  const snap = filter(filter(crack, "high", 2000), "low", 5000)
  for (const side of [0, 1] as const)
    for (let i = 0; i < metal[side].length; i++) metal[side][i]! += snap[side][i]! * 0.8 * power

  hit(metal, "crashTight", { at, gain: 0.34 * power, pan: 0.25 })
  hit(metal, "crash", {
    at,
    gain: (rank > 1 ? 0.42 : 0.28) * power,
    pan: -0.3,
    hold: 0.3 + rank * 0.2,
    release: 0.9,
  })
  if (rank > 2)
    hit(metal, "crashWide", { at, gain: 0.36 * power, pan: 0.45, hold: 0.9, release: 1.2 })
  if (rank > 3) hit(metal, "gong", { at, gain: 0.3 * power, hold: 2, release: 2 })
  // Metal on metal: the coin itself.
  hit(metal, "anvil", { at, gain: 0.26 * power, pan: 0.05 })
  hit(metal, "cymbalBell", { at, gain: 0.12 * power, pan: -0.15 })
  // Without most of the deep end, the blow survives a small speaker, and there is room to make it louder.
  const whole = finish(bus, 0.9, players)
  const deep = filter(whole, "low", 240)
  const drums = whole.map((side, s) =>
    side.map((value, i) => value - 0.55 * deep[s]![i]!),
  ) as Stereo
  return { at, drums, metal }
}

const run = (from: string[], up: number) => from.map((name) => pitch(name) + up)

/** Bells and harp running upwards. */
function sparkle(
  { note, between }: Orchestra,
  { dry, wet }: Bus,
  at: number,
  notes: number[],
  step: number,
  power: number,
) {
  for (const [i, midi] of notes.entries()) {
    const playing = {
      at: at + i * step,
      gain: 0.085 * power,
      pan: between(-0.6, 0.6),
      hold: 0.5,
      release: 0.5,
    }
    note(dry, "glock", midi, playing)
    note(wet, "glock", midi, playing)
    if (midi <= 90) note(dry, "harp", midi - 12, { ...playing, gain: 0.1 * power })
  }
}

/** Coins raining from `from` to `to`. Every third lands close by, so that single coins stand out of the rain. */
function rain(
  players: Orchestra,
  { dry, wet }: Bus,
  from: number,
  to: number,
  count: number,
  key: number,
  power: number,
) {
  const { coin, hit, note, between, random } = players
  for (let i = 0; i < count; i++) {
    const t = (i + between(0.2, 0.8)) / count
    const at = from + (to - from) * t
    const close = i % 3 === 0
    // Thins out towards the end.
    const gain = (close ? between(0.7, 0.95) : between(0.2, 0.4)) * power * (1 - 0.4 * t)
    const playing = {
      at,
      gain,
      pan: between(-0.85, 0.85),
      speed: between(0.72, 1.12),
      hold: close ? 0.035 : 0.015,
      release: close ? 0.09 : 0.05,
    }
    coin(dry, playing)
    if (close) coin(wet, { ...playing, gain: gain * 0.25 })
    if (close && random() < 0.6)
      note(dry, "glock", key + [0, 4, 7, 12][Math.floor(random() * 4)]!, {
        at,
        gain: gain * 0.07,
        pan: -playing.pan,
        hold: 0.05,
        release: 0.2,
      })
    if (close && random() < 0.35)
      hit(dry, random() < 0.5 ? "triangle" : "triangleOther", {
        at,
        gain: gain * 0.22,
        pan: playing.pan,
        speed: between(1.1, 1.7),
        hold: 0.03,
        release: 0.15,
      })
  }
}

/** Everything before the first hit: a low hum under the end of the tear, then the climb, one step per tier. */
function climb(players: Orchestra, tier: TierId, seconds: number): Stereo {
  const { hit, note, between } = players
  const { steps, hush } = fanfares[tier]
  const rank = ranks[tier]
  const end = hush / 1000
  const bus: Bus = { dry: silence(seconds), wet: silence(seconds) }
  const noise = seededRandom(7)

  // The hum: detuned saws an octave apart that open up and rise by an octave on the way.
  const hum = silence(seconds)
  const phases = [0, 0.3, 0.6, 0.1, 0.8, 0.45]
  const voices = [1, 1.006, 0.994, 2.003, 1.5, 3.01]
  const climbed = (t: number) => 12 * (t / end) ** 2.2 * (0.5 + rank / 8)
  let opened: [number, number] = [0, 0]
  const breath = silence(seconds)
  for (let i = 0; i < end * rate; i++) {
    const t = i / rate
    const root = 73.42 * 2 ** (climbed(t) / 12)
    const cut = 1 - Math.exp((-2 * Math.PI * (160 + 2600 * (t / end) ** 2.4)) / rate)
    let left = 0
    let right = 0
    for (const [v, ratio] of voices.entries()) {
      phases[v] = (phases[v]! + (root * ratio) / rate) % 1
      const value = (2 * phases[v]! - 1) / voices.length
      left += value * (v % 2 ? 0.5 : 1)
      right += value * (v % 2 ? 1 : 0.5)
    }
    opened = [opened[0] + (left - opened[0]) * cut, opened[1] + (right - opened[1]) * cut]
    // A tremble that quickens towards the end.
    const tremble = 1 - 0.28 * (t / end) * (1 + Math.sin(2 * Math.PI * (4 * t + (5 * t * t) / end)))
    const swell = Math.min(1, t / 0.12) * (0.4 + 0.6 * (t / end) ** 1.7) * tremble
    hum[0][i] = opened[0] * swell
    hum[1][i] = opened[1] * swell
    const air = (t / end) ** 2.6
    breath[0][i] = (noise() * 2 - 1) * air
    breath[1][i] = (noise() * 2 - 1) * air
  }
  const air = filter(filter(breath, "high", 1400), "low", 9000)
  for (const side of [0, 1] as const)
    for (let i = 0; i < hum[side].length; i++)
      bus.dry[side][i]! += hum[side][i]! * 0.5 + air[side][i]! * (0.03 + rank * 0.012)

  const ladder = ["D4", "Fs4", "A4", "D5"].map(pitch)
  for (const [i, ms] of steps.entries()) {
    const at = ms / 1000
    const power = 0.42 + i * 0.16
    hit(bus.dry, i % 2 ? "greatDrum" : "greatDrumSoft", {
      at,
      gain: 0.42 * power,
      pan: i % 2 ? 0.2 : -0.2,
    })
    hit(bus.dry, "greatDrumSticks", { at, gain: 0.3 * power, speed: 1.3 + i * 0.12 })
    hit(bus.dry, "timpaniD", { at, gain: 0.26 * power, speed: 1.03 })
    hit(bus.wet, "greatDrum", { at, gain: 0.3 * power })
    const midi = ladder[i]!
    const long = { at, gain: 0.1 * power, hold: 0.4, release: 0.5 }
    note(bus.dry, "harp", midi, { ...long, gain: 0.2 * power, pan: -0.3 })
    note(bus.dry, "harp", midi + 12, { ...long, gain: 0.15 * power, pan: 0.3 })
    note(bus.dry, "glock", midi + 24, { ...long, gain: 0.1 * power })
    note(bus.wet, "glock", midi + 24, { ...long, gain: 0.1 * power })
    note(bus.dry, "horn", midi, { ...long, gain: 0.12 * power, hold: 0.24, release: 0.3 })
    note(bus.wet, "horn", midi, { ...long, gain: 0.12 * power, hold: 0.24, release: 0.3 })
  }

  // Drum beats that close up on the hush, and the swell of a real cymbal, whose peak the hush cuts off.
  let at = steps.at(-1)! / 1000
  let gap = 0.24
  for (let i = 0; at + gap < end - 0.03; i++) {
    at += gap
    gap = Math.max(0.05, gap * 0.82)
    hit(bus.dry, "greatDrumSoft", {
      at,
      gain: (0.1 + 0.16 * (at / end) ** 2) * (0.7 + rank * 0.1),
      pan: i % 2 ? 0.35 : -0.35,
      speed: 1.05 + between(-0.02, 0.02) + i * 0.012,
    })
  }
  const swell = rank > 2 ? "cymbalSwellLong" : "cymbalSwell"
  const peakAt = rank > 2 ? 3.55 : 1.52
  const start = Math.max(0.3, end - (rank > 2 ? 1.9 : 0.85))
  hit(bus.dry, swell, {
    at: start,
    from: peakAt - (end - start),
    gain: 0.16 + rank * 0.05,
    rise: 0.35,
  })
  return finish(bus, 0.9, players)
}

function finish({ dry, wet }: Bus, seconds: number, { random }: Orchestra): Stereo {
  const room = hall(wet, seconds, random)
  return dry.map((side, s) => side.map((value, i) => value + room[s]![i]! * 0.5)) as Stereo
}

const sum = (a: Stereo, b: Stereo) =>
  a.map((side, s) => side.map((value, i) => value + b[s]![i]!)) as Stereo

const line = ["A4", "D5", "Fs5", "A5"]

/** The hits, the music and the coins, apart, so that a hit can push the rest aside. */
export type Celebration = { slams: Slam[]; music: Stereo; coins: Stereo }

function celebrate(players: Orchestra, tier: TierId, seconds: number): Celebration {
  const { hit, note } = players
  const table: Fanfare = fanfares[tier]
  const rank = ranks[tier]
  const first = table.hits[0] / 1000
  const last = table.end / 1000
  const bus: Bus = { dry: silence(seconds), wet: silence(seconds) }
  const purse: Bus = { dry: silence(seconds), wet: silence(seconds) }
  const play = (at: number, hold: number, melody: string, chord: Chord, power: number) =>
    brass(players, bus, at, hold, melody, chord, power)

  if (rank < 3) {
    const name = table.name / 1000
    const power = rank === 1 ? 0.62 : 0.8
    const slams = [slam(players, seconds, first, "timpaniD", rank === 1 ? 0.8 : 0.9, rank)]
    play(first, 0.2, line[0]!, major("D"), power)
    if (rank === 2) play(first + 0.36, 0.18, line[1]!, major("G"), power)
    const hold = rank === 1 ? 0.62 : 0.95
    play(name, hold, line[rank]!, major("D"), power)
    hit(bus.dry, "crash", { at: name, gain: 0.1 + rank * 0.05, pan: 0.3, hold: 0.5, release: 0.9 })
    hit(bus.dry, "timpaniD", { at: name, gain: 0.2 * power, speed: 1.03 })
    if (rank === 2)
      strings(
        players,
        bus,
        name,
        0.9,
        [
          ["violin", "D5"],
          ["violin", "A5"],
        ],
        0.7,
      )
    sparkle(
      players,
      bus,
      name + 0.05,
      run(["D5", "Fs5", "A5", "D6", "Fs6", "A6"].slice(0, 3 + rank), 12),
      0.075,
      1,
    )
    // The last chord stays, softly, until the coin leaves.
    const rest = { at: name + 0.25, rise: 0.3, release: 0.5, hold: last - 0.75 - name }
    for (const [i, one] of ["D3", "A3", "D4", "Fs4"].entries()) {
      note(bus.dry, "horn", pitch(one), { ...rest, gain: 0.15, pan: (i - 1.5) * 0.4 })
      note(bus.wet, "horn", pitch(one), { ...rest, gain: 0.08, pan: (1.5 - i) * 0.4 })
    }
    note(bus.dry, "violin", pitch(line[rank]!), { ...rest, gain: 0.13, pan: 0.3 })
    note(bus.dry, "violin", pitch(line[rank]!) - 12, { ...rest, gain: 0.13, pan: -0.3 })
    rain(players, purse, first + 0.3, last - 0.45, rank === 1 ? 14 : 24, pitch("D7"), 0.8)
    note(bus.wet, "bell", pitch("D5"), { at: name, gain: 0.05, hold: 1.4, release: 0.6 })
    return { slams, music: finish(bus, 1.5, players), coins: finish(purse, 1, players) }
  }

  const slams = [slam(players, seconds, first, "timpaniD", 1, 3)]
  const power = rank === 4 ? 0.8 : 1
  const long = rank === 4 ? 0.72 : 1.5
  play(first, 0.28, line[0]!, major("D"), power)
  play(first + 0.42, 0.18, line[1]!, major("G"), power)
  play(first + 0.7, 0.18, line[2]!, major("Bm"), power)
  play(first + 0.98, long, line[3]!, major("D"), power * 1.05)
  hit(bus.dry, "crash", { at: first + 0.98, gain: 0.3 * power, pan: 0.35, hold: 0.8, release: 1.2 })
  hit(bus.dry, "timpaniD", { at: first + 0.98, gain: 0.34 * power, speed: 1.03 })
  hit(bus.dry, "greatDrum", { at: first + 0.98, gain: 0.3 * power })
  strings(
    players,
    bus,
    first + 0.98,
    long,
    [
      ["violin", "D5"],
      ["violin", "Fs5"],
      ["violin", "A5"],
      ["viola", "A4"],
    ],
    0.9 * power,
  )
  note(bus.wet, "bell", pitch("D5"), { at: first + 0.98, gain: 0.07, hold: 2, release: 0.8 })
  const up = run(["D5", "Fs5", "A5", "D6", "Fs6", "A6", "D7"], 12)
  sparkle(players, bus, first + 1.02, up, 0.07, power)

  if (rank === 3) {
    hit(bus.dry, "chimesUp", {
      at: first + 1.1,
      gain: 0.12,
      from: 0.1,
      rise: 0.05,
      hold: 1.6,
      release: 1.2,
    })
    rain(players, purse, first + 0.3, last - 0.7, 58, pitch("D7"), 1)
    // The melody once more, far away, while the light settles.
    for (const [i, name] of ["A5", "D6", "Fs6", "A6"].entries()) {
      const playing = {
        at: first + 2.72 + i * 0.17,
        gain: 0.075,
        pan: 0.3 - i * 0.2,
        hold: 0.7,
        release: 0.6,
      }
      note(bus.dry, "glock", pitch(name), playing)
      note(bus.wet, "glock", pitch(name), playing)
      note(bus.dry, "harp", pitch(name) - 12, { ...playing, gain: 0.07 })
    }
    return { slams, music: finish(bus, 2.1, players), coins: finish(purse, 1, players) }
  }

  // Grail: all of it falls away, then comes back a whole tone higher and larger.
  const second = table.hits[1]! / 1000
  const dip = table.dip! / 1000
  rain(players, purse, first + 0.3, dip, 28, pitch("D7"), 0.9)
  // It is silent for a tenth of a second before the second hit.
  const falling = (side: Float64Array) =>
    side.map((value, i) => {
      const t = i / rate
      return value * (t < dip ? 1 : Math.max(0, 1 - (t - dip) / (second - dip - 0.1)) ** 1.6)
    })
  const before = finish(bus, 2.1, players).map(falling) as Stereo
  const coinsBefore = finish(purse, 1, players).map(falling) as Stereo

  const after: Bus = { dry: silence(seconds), wet: silence(seconds) }
  const hoard: Bus = { dry: silence(seconds), wet: silence(seconds) }
  const at = (beat: number) => second + beat
  slams.push(slam(players, seconds, second, "timpaniE", 1.15, 4))
  const full = (beat: number, hold: number, melody: string, chord: Chord) =>
    brass(players, after, at(beat), hold, melody, chord, 1.1)
  full(0, 0.26, "B4", major("E"))
  full(0.3, 0.15, "E5", major("E"))
  full(0.48, 0.15, "Gs5", major("E"))
  full(0.66, 0.6, "B5", major("E"))
  full(1.3, 0.19, "A5", major("A"))
  full(1.52, 0.19, "Gs5", major("E"))
  full(1.74, 0.29, "Cs6", major("A6"))
  full(2.06, 1.15, "B5", major("E"))
  const choir = (beat: number, hold: number, names: [Family, string][]) =>
    strings(players, after, at(beat), hold, names, 1.35)
  choir(0, 1.24, [
    ["viola", "E4"],
    ["viola", "B4"],
    ["violin", "Gs4"],
    ["violin", "E5"],
    ["violin", "B5"],
    ["violin", "E6"],
  ])
  choir(1.3, 0.7, [
    ["viola", "E4"],
    ["viola", "A4"],
    ["violin", "Cs5"],
    ["violin", "E5"],
    ["violin", "A5"],
    ["violin", "Cs6"],
  ])
  choir(2.06, 1.7, [
    ["viola", "E4"],
    ["viola", "B4"],
    ["violin", "Gs4"],
    ["violin", "E5"],
    ["violin", "Gs5"],
    ["violin", "B5"],
    ["violin", "E6"],
  ])
  for (const [beat, gain] of [
    [0.66, 0.26],
    [2.06, 0.34],
  ] as const) {
    hit(after.dry, "crashWide", { at: at(beat), gain, pan: 0.4, hold: 0.9, release: 1.6 })
    hit(after.dry, "timpaniE", { at: at(beat), gain: 0.34, speed: 0.971 })
    hit(after.dry, "greatDrum", { at: at(beat), gain: 0.32 })
    note(after.wet, "bell", pitch("E5"), { at: at(beat), gain: 0.08, hold: 2.4, release: 0.8 })
  }
  sparkle(players, after, at(0.7), run(["E5", "Gs5", "B5", "E6", "Gs6", "B6", "E7"], 12), 0.065, 1)
  sparkle(players, after, at(2.1), run(["E5", "Gs5", "B5", "E6", "Gs6", "B6", "E7"], 12), 0.08, 1)
  hit(after.dry, "chimesUp", {
    at: at(0.1),
    gain: 0.13,
    from: 0.1,
    rise: 0.05,
    hold: 2.4,
    release: 1.5,
  })
  hit(after.dry, "chimesDown", {
    at: at(2.9),
    gain: 0.1,
    from: 1.2,
    rise: 0.5,
    hold: 0.9,
    release: 0.9,
  })
  rain(players, hoard, at(0.3), last - 0.8, 100, pitch("E7"), 1.1)
  for (const [i, name] of ["B5", "E6", "Gs6", "B6"].entries()) {
    const playing = {
      at: at(3.35) + i * 0.2,
      gain: 0.07,
      pan: 0.3 - i * 0.2,
      hold: 0.7,
      release: 0.5,
    }
    note(after.dry, "glock", pitch(name), playing)
    note(after.wet, "glock", pitch(name), playing)
  }
  return {
    slams,
    music: sum(before, finish(after, 2.6, players)),
    coins: sum(coinsBefore, finish(hoard, 1, players)),
  }
}

/** The two halves apart, because the hush has to be silent whatever still rings before it. */
export function perform(files: Record<Source, Uint8Array>, tier: TierId) {
  const { end } = fanfares[tier]
  const seconds = (end + soundTail) / 1000
  const players = orchestra(files, 20_261_223 + ranks[tier])
  const shine = (signal: Stereo) => bell(bell(filter(signal, "high", 32), 3200, 2), 260, 1.5)
  const start = shine(climb(players, tier, seconds))
  const { slams, music, coins } = celebrate(players, tier, seconds)
  return { climb: start, slams, music: shine(music), coins }
}
