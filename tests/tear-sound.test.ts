import { expect, test } from "bun:test"

import {
  decibels,
  restFade,
  tearEngine,
  type Voice,
} from "../src/edition/pack-opening/tear-sound/engine"
import {
  grainCount,
  grainSeconds,
  ripCount,
  ripSeconds,
} from "../src/edition/pack-opening/tear-sound/material"
import { tearPlayer } from "../src/edition/pack-opening/tear-sound/player"

const sounds = (voices: Voice[]) => voices.filter(({ sample }) => sample !== "rest")

test("only newly torn distance sounds until the seal closes", () => {
  const engine = tearEngine(grainCount, 3)
  expect(sounds(engine.move(0, 0))).toHaveLength(0)
  expect(sounds(engine.move(0.6, 600)).length).toBeGreaterThan(0)
  expect(sounds(engine.move(0.6, 800))).toHaveLength(0)
  expect(sounds(engine.move(0.25, 900))).toHaveLength(0)
  expect(sounds(engine.move(0.6, 1000))).toHaveLength(0)
  expect(sounds(engine.move(0.8, 1200)).length).toBeGreaterThan(0)
  engine.reseal()
  expect(sounds(engine.move(0, 1600))).toHaveLength(0)
  expect(sounds(engine.move(0.6, 2200)).length).toBeGreaterThan(0)
})

test("each pack schedules one closing rip, even after returning an unfinished tear", () => {
  for (const stepTime of [30, 100, 200]) {
    const engine = tearEngine(grainCount, 5)
    engine.move(0, 0)
    engine.move(0.5, 500)
    engine.reseal()
    engine.move(0, 900)
    const voices = [0.2, 0.8, 1, 0.9, 1].flatMap((progress, step) =>
      engine.move(progress, 900 + (step + 1) * stepTime),
    )
    expect(sounds(voices).filter(({ sample }) => sample === "rip")).toHaveLength(1)
  }
})

test("grains reach silence within 80 ms of the last movement", () => {
  const engine = tearEngine(grainCount, 3)
  const movedAt = 500
  engine.move(0, 0)
  const voices = engine.move(0.5, movedAt)
  expect(sounds(voices).length).toBeGreaterThan(0)
  const rest = voices.find(({ sample }) => sample === "rest")
  expect(rest).toBeDefined()
  expect(rest!.at + restFade - movedAt).toBeLessThanOrEqual(80)
})

test.each([
  [6709, 16],
  [3771, 29.35],
] as const)("tear seed %i in %f ms stays below -3 dBFS with one closing rip", (seed, elapsed) => {
  const sampleRate = 48_000
  // Positive plateaus make coincident voices add to a single, reproducible peak.
  const clip = (seconds: number) => {
    const length = Math.round(seconds * sampleRate)
    return Float32Array.from({ length }, (_, i) => Math.min(1, i / 48, (length - 1 - i) / 48))
  }
  const material = {
    sampleRate,
    grains: Array.from({ length: grainCount }, () => clip(grainSeconds)),
    rips: Array.from({ length: ripCount }, () => clip(ripSeconds)),
  }

  const mix = new Float64Array(sampleRate)
  const scheduled: number[] = []
  const context = {
    sampleRate,
    currentTime: 0,
    destination: {},
    createGain: () => ({
      connect() {},
      gain: {
        value: 1,
        cancelScheduledValues() {},
        setValueAtTime() {},
        linearRampToValueAtTime() {},
      },
    }),
    createBuffer(_channels: number, length: number) {
      const samples = new Float32Array(length)
      return { samples, copyToChannel: (data: Float32Array) => samples.set(data) }
    },
    createBufferSource() {
      let gain = { value: 1 }
      return {
        buffer: { samples: new Float32Array(0) },
        playbackRate: { value: 1 },
        connect(node: { gain: { value: number } }) {
          gain = node.gain
        },
        start(at: number) {
          const { samples } = this.buffer
          scheduled.push(samples.length / sampleRate)
          const start = at * sampleRate
          const rate = this.playbackRate.value
          for (let i = Math.ceil(start); i < mix.length; i++) {
            const index = Math.floor((i - start) * rate)
            if (index >= samples.length) break
            mix[i] += samples[index] * gain.value
          }
        },
      }
    },
  }
  const engine = tearEngine(grainCount, seed)
  const player = tearPlayer(context as unknown as AudioContext, material)
  const start = performance.now()
  player.play(engine.move(0, start))
  player.play(engine.move(1, start + elapsed))
  const peak = mix.reduce((maximum, value) => Math.max(maximum, Math.abs(value)), 0)
  expect(peak).toBeGreaterThan(0)
  expect(peak).toBeLessThanOrEqual(decibels(-3))
  expect(scheduled.filter((duration) => duration > grainSeconds)).toHaveLength(1)
  expect(scheduled.length).toBeGreaterThan(1)
})
