import { expect, test } from "bun:test"

import { tearEngine, type Voice } from "../scripts/design-review/tear-sound/engine"
import { band, spectrum } from "../scripts/design-review/tear-sound/measure/analysis"
import { render } from "../scripts/design-review/tear-sound/measure/render"
import { envelope } from "../scripts/design-review/tear-sound/player"
import { synthesized } from "../scripts/design-review/tear-sound/synthesized"

const frame = 1000 / 60
const isRip = ({ sample }: Voice) => sample === "rip"

/** Moves the tear at `speed` pack widths per second and returns what each frame asked for. */
function pull(
  engine: ReturnType<typeof tearEngine>,
  from: number,
  to: number,
  speed: number,
  start = 0,
) {
  const frames: { progress: number; time: number; voices: Voice[] }[] = []
  const duration = (Math.abs(to - from) / speed) * 1000
  for (let elapsed = 0; elapsed < duration + frame; elapsed += frame) {
    const progress = from + (to - from) * Math.min(1, elapsed / duration)
    const time = start + elapsed
    frames.push({ progress, time, voices: engine.move(progress, time) })
  }
  return frames
}
const sounds = (frames: ReturnType<typeof pull>) => frames.flatMap(({ voices }) => voices)
const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length

test("the same movement and seed give the same sounds, another seed gives others", () => {
  const play = (seed: number) => sounds(pull(tearEngine(32, seed), 0, 1, 1))
  expect(play(7)).toEqual(play(7))
  expect(play(7)).not.toEqual(play(8))
})

test("a faster tear is denser, louder and brighter", () => {
  const [slow, normal, fast] = [0.25, 1, 3].map((speed) => {
    const voices = sounds(pull(tearEngine(32, 1), 0, 0.98, speed))
    return {
      perSecond: voices.length / (0.98 / speed),
      peak: mean(voices.map(({ peak }) => peak)),
      cutoff: mean(voices.map(({ cutoff }) => cutoff!)),
      length: mean(voices.map(({ length }) => length)),
    }
  })
  expect(slow.perSecond).toBeLessThan(normal.perSecond)
  expect(normal.perSecond).toBeLessThan(fast.perSecond)
  expect(slow.peak).toBeLessThan(normal.peak)
  expect(normal.peak).toBeLessThan(fast.peak)
  expect(slow.cutoff).toBeLessThan(normal.cutoff)
  expect(normal.cutoff).toBeLessThan(fast.cutoff)
  expect(slow.length).toBeGreaterThan(fast.length)
})

test("only film that tears for the first time sounds", () => {
  const engine = tearEngine(32, 3)
  pull(engine, 0, 0.45, 1)
  const rest = [1000, 1016, 1500].map((time) => ({
    progress: 0.45,
    time,
    voices: engine.move(0.45, time),
  }))
  const back = pull(engine, 0.45, 0.35, 0.6, 3000)
  const again = pull(engine, 0.35, 0.45, 1, 4000)
  expect(sounds([...rest, ...back, ...again])).toBeEmpty()
  expect(sounds(pull(engine, 0.45, 0.6, 1, 5000))).not.toBeEmpty()
})

test("after the seal closes, the next tear sounds from where it starts", () => {
  const engine = tearEngine(32, 3)
  pull(engine, 0, 0.6, 1)
  engine.reseal()
  expect(sounds(pull(engine, 0, 0.3, 1, 2000))).not.toBeEmpty()
})

test("the closing rip sounds once, however the tear ends", () => {
  for (const speed of [0.1, 1, 12]) {
    const engine = tearEngine(32, 5)
    const voices = sounds([...pull(engine, 0, 1, speed), ...pull(engine, 1, 1, 1, 20_000)])
    expect(voices.filter(isRip)).toHaveLength(1)
  }
})

test("nothing starts later than a frame and 5 ms, or lasts past 80 ms, after the frame that caused it", () => {
  for (let seed = 0; seed < 50; seed++)
    for (const { time, voices } of pull(tearEngine(32, seed), 0, 0.98, 3)) {
      if (voices.length) expect(voices[0].at - time).toBeLessThanOrEqual(frame + 5)
      for (const voice of voices) {
        expect(voice.at).toBeGreaterThanOrEqual(time)
        expect(voice.at + voice.length - time).toBeLessThan(80)
      }
    }
})

test("a grain does not come back within the next six", () => {
  const order = sounds(pull(tearEngine(32, 9), 0, 0.98, 0.25)).map(({ sample }) => sample)
  order.forEach((sample, i) => expect(order.slice(Math.max(0, i - 6), i)).not.toContain(sample))
})

test("a stalled frame does not pile up more than 24 sounds at once", () => {
  const engine = tearEngine(32, 2)
  engine.move(0, 0)
  const voices = engine.move(0.98, 1)
  for (const { at } of voices)
    expect(
      voices.filter((other) => other.at <= at && at < other.at + other.length).length,
    ).toBeLessThanOrEqual(24)
})

test("no sound starts to fall before it is at its peak, which would cut the rise off with a click", () => {
  for (let seed = 0; seed < 20; seed++)
    for (const voice of sounds(pull(tearEngine(32, seed), 0, 1, 1, 1234.5))) {
      const { full, fall, end } = envelope(voice, voice.at / 1000)
      expect(fall).toBeGreaterThanOrEqual(full)
      expect(end).toBeGreaterThan(fall)
    }
})

test("a slow tear crackles instead of knocking: its low end stays 10 dB under the rest", () => {
  const { material, steps } = synthesized(48_000)
  for (const _ of steps);
  for (const speed of [0.25, 0.35, 0.5]) {
    const voices = sounds(pull(tearEngine(material.grains.length, 1), 0, 0.98, speed))
    const power = spectrum(render(voices, material, 0.98 / speed + 0.1))
    const level = (from: number, to: number) => 10 * Math.log10(band(power, 48_000, from, to))
    expect(level(500, 900)).toBeLessThan(level(1500, 9000) - 10)
  }
})
