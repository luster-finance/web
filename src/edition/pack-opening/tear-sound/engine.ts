// Turns the movement of a tear into sounds to schedule. It knows nothing about the page or Web Audio: the same seed and
// the same movement always give the same sounds. player.ts plays them.
import { grainGroups, grainSeconds } from "./material"

/** One sound to start at `at`, on the clock the movement was given in (ms). */
export type Sound = {
  at: number
  /** Index into the material's grains, or the one closing rip. */
  sample: number | "rip"
  /** Which of the material's rips: 0 is the first, just under 1 the last. */
  take: number
  /** Playback rate of the sample. */
  rate: number
  /** What a 1 in the sample comes out as, 1 = full scale. */
  gain: number
}
/** Fades the grains, but not the rip, out from `at` on. The next rest takes the place of one that has not begun. */
export type Rest = { at: number; sample: "rest" }
export type Voice = Sound | Rest

export type TearEngine = {
  /** The tear is at `progress` (0 to 1, one pack width) at `time` (ms). Returns what to play for the way it came. */
  move(progress: number, time: number): Voice[]
  /** The seal looks new again. The next movement tears from wherever it starts. */
  reseal(): void
}

/** Mean distance between two pops, in pack widths, and how far each one strays from it. */
const spacing = 1 / 22
const spread = 0.35
/** Milliseconds from the first grain of a pop to the second, if it has one. */
const secondAfter = [10, 25] as const
const slowestRate = 0.92
const fastestRate = 1.08
const speedSmoothing = 40
/** Has to stay under the size of a group, or there is nothing left to pick. */
const repeatAfter = 9
const maxSounds = 24
const ripAt = 0.985
const ripLevel = -9
/** Gives the sound a head start on the audio thread. */
const lead = 4
/** After a stalled frame the pops do not trail behind the finger for as long as the stall. */
const longestFrame = 34
/** A finger that skips two frames is still tearing. One that rests longer is silent within 80 ms, the fade included. */
export const restAfter = 54
export const restFade = 22

/** How a tear sounds at the speeds (pack widths per second) the groups of grains stand for: the mean peak (dBFS) and
 * how often a pop has a second grain. */
export const feels = [
  { speed: 0.25, level: -26, second: 0.25 },
  { speed: 1, level: -20, second: 0.35 },
  { speed: 3, level: -15, second: 0.15 },
] as const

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

/** Between two speeds, `group` lies between their groups: 0.3 takes three grains of ten from the faster one. */
export function feelAt(speed: number) {
  const after = feels.findIndex((feel) => feel.speed > speed)
  if (after === 0) return { ...feels[0], group: 0 }
  if (after === -1) return { ...feels[grainGroups - 1], group: grainGroups - 1 }
  const a = feels[after - 1]
  const b = feels[after]
  const t = Math.log(speed / a.speed) / Math.log(b.speed / a.speed)
  return {
    group: after - 1 + t,
    level: a.level + (b.level - a.level) * t,
    second: a.second + (b.second - a.second) * t,
  }
}

export function tearEngine(grainCount: number, seed: number): TearEngine {
  const random = seededRandom(seed)
  const between = (from: number, to: number) => from + (to - from) * random()
  const groupSize = grainCount / grainGroups
  let last: { progress: number; time: number } | null = null
  /** Where the next pop is. It only moves forward, so what is already torn stays silent. */
  let nextPop = 0
  let speed = 0
  let ripped = false
  let recent: number[] = []
  /** Starts of the grains that may still sound. */
  let sounding: number[] = []

  const step = () => spacing * between(1 - spread, 1 + spread)

  function pickGrain(position: number) {
    const group = Math.min(grainGroups - 1, Math.floor(position + random()))
    let sample: number
    do sample = Math.floor((group + random()) * groupSize)
    while (recent.includes(sample))
    recent = [...recent, sample].slice(-repeatAfter)
    return sample
  }

  function popAt(at: number): Sound[] {
    const { group, level, second } = feelAt(speed)
    const starts = random() < second ? [at, at + between(...secondAfter)] : [at]
    return starts.map((start) => ({
      at: start,
      sample: pickGrain(group),
      take: 0,
      rate: between(slowestRate, fastestRate),
      gain: decibels(level),
    }))
  }

  /** Leaves out what would be one too many at once. */
  function limit(sounds: Sound[], now: number) {
    const longest = (grainSeconds * 1000) / slowestRate
    sounding = sounding.filter((at) => at + longest > now)
    return sounds.filter(({ at }) => {
      if (sounding.filter((other) => Math.abs(other - at) < longest).length >= maxSounds)
        return false
      sounding.push(at)
      return true
    })
  }

  return {
    move(progress, time) {
      if (!last) {
        last = { progress, time }
        speed = 0
        nextPop = progress + step() * random()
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
      const pops: Sound[] = []
      const end = Math.min(progress, ripAt)
      while (nextPop <= end) {
        // A pop can lie behind `from` only when the movement skipped it, so it sounds at the start of the frame.
        pops.push(...popAt(reachedAt(Math.max(from, nextPop))))
        nextPop += step()
      }
      const grains = limit(pops, time)
      const voices: Voice[] = sounding.length ? [{ at: time + restAfter, sample: "rest" }] : []
      voices.push(...grains)
      if (progress > ripAt) {
        ripped = true
        voices.push({
          at: reachedAt(Math.max(from, ripAt)),
          sample: "rip",
          take: random(),
          rate: between(slowestRate, fastestRate),
          gain: decibels(ripLevel),
        })
      }
      return voices
    },
    reseal() {
      last = null
    },
  }
}
