// Turns the movement of a tear into sounds to schedule. It knows nothing about the page or Web Audio: the same seed and
// the same movement always give the same sounds. player.ts plays them.

/** One sound to start at `at`, on the clock the movement was given in (ms). */
export type Voice = {
  at: number
  /** Index into the material's grains, or the one closing rip. */
  sample: number | "rip"
  /** How long it sounds (ms), from the first sample to exactly 0. */
  length: number
  attack: number
  release: number
  /** Playback rate of the sample. */
  rate: number
  /** Peak it should reach, 1 = full scale. */
  peak: number
  /** Lets through what lies between `floor` and `cutoff` (Hz). A `cutoff` of `null` plays the sample as it is. */
  floor: number
  cutoff: number | null
}

export type TearEngine = {
  /** The tear is at `progress` (0 to 1, one pack width) at `time` (ms). Returns what to play for the way it came. */
  move(progress: number, time: number): Voice[]
  /** The seal looks new again. The next movement tears from wherever it starts. */
  reseal(): void
}

const pop = {
  /** Mean distance between two pops, in pack widths, and how far each one strays from it. */
  spacing: 1 / 22,
  spread: 0.35,
  longest: 30,
  grains: [2, 4],
} as const
const speedSmoothing = 40
const repeatAfter = 6
const maxVoices = 24
const ripAt = 0.985
/** Gives the sound a head start on the audio thread. */
const lead = 4
/** After a stalled frame the pops do not trail behind the finger for as long as the stall. */
const longestFrame = 34

export const rip = { length: 200, release: 60, peak: decibels(-9) }

type Feel = {
  /** Peak of one grain (dBFS). */
  level: number
  /** Hz. A slow tear is dull, so its low end would come forward as a knock. The floor takes that away. */
  floor: number
  cutoff: number
  /** Milliseconds. `gap` is the time between two grains of one pop. */
  length: number
  attack: number
  gapMin: number
  gapMax: number
}
/** How a tear sounds at three speeds (pack widths per second). Speeds in between are blended. */
export const feels: readonly (readonly [speed: number, feel: Feel])[] = [
  [0.25, { level: -26, floor: 1500, cutoff: 1800, length: 14, attack: 1, gapMin: 5, gapMax: 9 }],
  [1, { level: -20, floor: 100, cutoff: 4700, length: 9, attack: 0.6, gapMin: 3.2, gapMax: 6 }],
  [3, { level: -15, floor: 100, cutoff: 12_000, length: 5.5, attack: 0.3, gapMin: 2, gapMax: 4 }],
]

export function decibels(level: number) {
  return 10 ** (level / 20)
}

/** Mulberry32. */
export function seededRandom(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function feelAt(speed: number): Feel {
  const after = feels.findIndex(([at]) => at > speed)
  if (after === 0) return feels[0][1]
  if (after === -1) return feels.at(-1)![1]
  const [from, a] = feels[after - 1]
  const [to, b] = feels[after]
  const t = Math.log(speed / from) / Math.log(to / from)
  const blend = (key: keyof Feel) => a[key] + (b[key] - a[key]) * t
  return {
    level: blend("level"),
    // Stays up until close to the next speed: half way, the sound is still too dull to do without it.
    floor: a.floor * (b.floor / a.floor) ** (t ** 3),
    cutoff: a.cutoff * (b.cutoff / a.cutoff) ** t,
    length: blend("length"),
    attack: blend("attack"),
    gapMin: blend("gapMin"),
    gapMax: blend("gapMax"),
  }
}

export function tearEngine(grainCount: number, seed: number): TearEngine {
  const random = seededRandom(seed)
  const between = (from: number, to: number) => from + (to - from) * random()
  let last: { progress: number; time: number } | null = null
  /** Where the next pop is. It only moves forward, so what is already torn stays silent. */
  let nextPop = 0
  let speed = 0
  let ripped = false
  let recent: number[] = []
  let sounding: Voice[] = []

  const spacing = () => pop.spacing * between(1 - pop.spread, 1 + pop.spread)

  function pickGrain() {
    let sample: number
    do sample = Math.floor(random() * grainCount)
    while (recent.includes(sample))
    recent = [...recent, sample].slice(-repeatAfter)
    return sample
  }

  function popAt(at: number): Voice[] {
    const feel = feelAt(speed)
    const count = Math.floor(between(pop.grains[0], pop.grains[1] + 1))
    const voices: Voice[] = []
    let offset = 0
    for (let i = 0; i < count; i++) {
      const length = Math.min(feel.length * between(0.75, 1.25), pop.longest - offset)
      if (i >= pop.grains[0] && length < feel.length * 0.75) break
      voices.push({
        at: at + offset,
        sample: pickGrain(),
        length,
        attack: feel.attack,
        release: length - feel.attack,
        rate: 0.85 * (1.18 / 0.85) ** random(),
        peak: decibels(feel.level + between(-3, 3)),
        floor: feel.floor,
        cutoff: feel.cutoff,
      })
      offset += between(feel.gapMin, feel.gapMax)
    }
    return voices
  }

  /** Keeps the loudest when too many would sound at once. */
  function limit(voices: Voice[], now: number) {
    sounding = sounding.filter((voice) => voice.at + voice.length > now)
    const kept = [...voices]
      .sort((a, b) => b.peak - a.peak)
      .filter((voice) => {
        const overlaps = sounding.filter(
          (other) => other.at < voice.at + voice.length && voice.at < other.at + other.length,
        )
        if (overlaps.length >= maxVoices) return false
        sounding.push(voice)
        return true
      })
    return kept.sort((a, b) => a.at - b.at)
  }

  return {
    move(progress, time) {
      if (!last) {
        last = { progress, time }
        speed = 0
        nextPop = progress + spacing() * random()
        return []
      }
      const elapsed = Math.max(1, time - last.time)
      const from = last.progress
      const distance = progress - from
      last = { progress, time }
      const keep = Math.exp(-elapsed / speedSmoothing)
      speed = speed * keep + (Math.max(0, distance) / elapsed) * 1000 * (1 - keep)
      if (distance <= 0 || ripped) return []

      const frame = Math.min(elapsed, longestFrame)
      const reachedAt = (position: number) => time + lead + ((position - from) / distance) * frame
      const voices: Voice[] = []
      const end = Math.min(progress, ripAt)
      while (nextPop <= end) {
        // A pop can lie behind `from` only when the movement skipped it, so it sounds at the start of the frame.
        voices.push(...popAt(reachedAt(Math.max(from, nextPop))))
        nextPop += spacing()
      }
      if (progress > ripAt) {
        ripped = true
        voices.push({
          at: reachedAt(Math.max(from, ripAt)),
          sample: "rip",
          length: rip.length,
          attack: 0.3,
          release: rip.release,
          rate: 1,
          peak: rip.peak,
          floor: 0,
          cutoff: null,
        })
      }
      return limit(voices, time)
    },
    reseal() {
      last = null
    },
  }
}
