import { expect, spyOn, test } from "bun:test"
import { statSync } from "node:fs"

import { soundTail } from "../src/edition/pack-opening/fanfare"
import { leadIn, markerLevel } from "../src/edition/pack-opening/reveal-sound/file"
import { revealPlayer } from "../src/edition/pack-opening/reveal-sound/player"
import {
  heardOffset,
  join,
  joinRise,
  startOf,
} from "../src/edition/pack-opening/reveal-sound/schedule"
import { tiers } from "../src/gacha/prizes"

test("the sound starts at the same place however much silence the decoder put in front", () => {
  for (const padding of [0, 1024, 2112]) {
    const samples = new Float32Array(48_000)
    samples[padding] = markerLevel
    expect(startOf(samples, 48_000)).toBeCloseTo(padding / 48_000 + leadIn, 6)
  }
  expect(() => startOf(new Float32Array(48_000), 48_000)).toThrow()
})

test("a sound that is late joins the picture where it is", () => {
  expect(join(2, 1, 5)).toEqual({ when: 2, offset: 0, rise: 0 })
  const late = join(1, 1.795, 5)!
  expect(late.when).toBeCloseTo(1.8, 6)
  expect(late.offset).toBeCloseTo(0.8, 6)
  expect(late.rise).toBe(joinRise)
  expect(join(1, 6, 5)).toBeUndefined()
})

test("the sound is scheduled early by as much as the speaker is late", () => {
  const clock = { currentTime: 3, now: 10, latency: 0.05 }
  expect(heardOffset(clock)).toBeCloseTo(-7.05, 6)
  // What the browser reports wins: 0.2 s ahead of the speaker.
  expect(heardOffset(clock, { contextTime: 2.8, performanceTime: 10_000 })).toBeCloseTo(-7.2, 6)
  // Zeros before the first sound, and a clock that is far off, are not believed.
  expect(heardOffset(clock, { contextTime: 0, performanceTime: 0 })).toBeCloseTo(-7.05, 6)
  expect(heardOffset(clock, { contextTime: 0.5, performanceTime: 10_000 })).toBeCloseTo(-7.05, 6)
})

function fakeContext(currentTime: number) {
  const ramps: { value: number; at: number }[] = []
  const starts: number[][] = []
  let stopped = 0
  const node = () => ({
    connect: <T>(next: T) => next,
    disconnect() {},
    gain: {
      setValueAtTime() {},
      linearRampToValueAtTime: (value: number, at: number) => ramps.push({ value, at }),
    },
  })
  const context = {
    currentTime,
    destination: {},
    createGain: node,
    createBufferSource: () => ({
      ...node(),
      start: (...args: number[]) => starts.push(args),
      stop: () => stopped++,
    }),
  }
  const samples = new Float32Array(48_000)
  samples[0] = markerLevel
  const sound = { duration: 4 + leadIn, sampleRate: 48_000, getChannelData: () => samples }
  return {
    player: revealPlayer(context as unknown as AudioContext, sound as unknown as AudioBuffer),
    ramps,
    starts,
    stopped: () => stopped,
  }
}

test("Skip silences the sound within 50 ms, and leaving for the result fades it", async () => {
  const now = spyOn(performance, "now").mockReturnValue(20_000)
  try {
    const { player, ramps, starts, stopped } = fakeContext(5)
    const playing = player.play(19_000)!
    expect(starts).toHaveLength(1)
    expect(starts[0]![0]).toBeCloseTo(5.005, 6)
    expect(starts[0]![1]).toBeCloseTo(1.005 + leadIn, 6)
    expect(ramps).toHaveLength(1)
    playing.leave()
    expect(ramps[1]).toEqual({ value: 0, at: 5 + soundTail / 1000 })
    const ending = playing.stop()
    expect(ramps[2]!.value).toBe(0)
    expect(ramps[2]!.at - 5).toBeLessThanOrEqual(0.05)
    await ending
    expect(stopped()).toBe(1)
    expect(player.play(15_000)).toBeUndefined()
  } finally {
    now.mockRestore()
  }
})

test("no file is heavier than 200 KB, nor all of them than 500 KB", () => {
  const sizes = tiers.map(
    ({ id }) =>
      statSync(new URL(`../src/edition/pack-opening/reveal-sound/${id}.m4a`, import.meta.url)).size,
  )
  expect(Math.max(...sizes)).toBeLessThanOrEqual(200_000)
  expect(sizes.reduce((sum, size) => sum + size)).toBeLessThanOrEqual(500_000)
})
