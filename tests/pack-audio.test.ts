import { afterAll, beforeAll, expect, spyOn, test } from "bun:test"

import type { PackSpeaker } from "../src/edition/pack-opening/audio-context"
import {
  grainCount,
  grainSeconds,
  ripCount,
  ripSeconds,
} from "../src/edition/pack-opening/tear-sound/material"
import { packAudio } from "../src/edition/pack-opening/tear-sound/pack-audio"
import { ripStart } from "../src/edition/pack-opening/tear-sound/recorded"

const originalFrame = Object.getOwnPropertyDescriptor(globalThis, "requestAnimationFrame")
beforeAll(() => {
  Object.assign(globalThis, {
    requestAnimationFrame: (frame: FrameRequestCallback) =>
      queueMicrotask(() => frame(performance.now())),
  })
})
afterAll(() => {
  if (originalFrame) Object.defineProperty(globalThis, "requestAnimationFrame", originalFrame)
  else Reflect.deleteProperty(globalThis, "requestAnimationFrame")
})

function fakeAudio() {
  const schedules: number[] = []
  const ready = Promise.withResolvers<void>()
  const recording = Promise.withResolvers<Response>()
  const request = spyOn(globalThis, "fetch").mockReturnValue(recording.promise)
  const sampleRate = 48_000
  const samples = new Float32Array(Math.ceil((ripStart(ripCount) + ripSeconds) * sampleRate))
  for (let i = 0; i < samples.length; i++) samples[i] = 0.1 * Math.sin((2 * Math.PI * i) / 40)
  samples[0] = 0.5
  let buffers = 0
  let brokenState = false
  const context = {
    get state() {
      if (brokenState) throw new Error("Audio state is unavailable")
      return "running"
    },
    currentTime: 0,
    sampleRate,
    decodeAudioData: async () => ({ sampleRate, getChannelData: () => samples }),
    createBuffer(_channels: number, length: number) {
      if (++buffers === grainCount + ripCount) ready.resolve()
      return { duration: length / sampleRate, copyToChannel() {} }
    },
    createGain: () => ({
      connect() {},
      disconnect() {},
      gain: { cancelScheduledValues() {}, setValueAtTime() {}, linearRampToValueAtTime() {} },
    }),
    createBufferSource() {
      return {
        buffer: undefined as AudioBuffer | undefined,
        connect() {},
        playbackRate: { value: 1 },
        start() {
          if (this.buffer) schedules.push(this.buffer.duration)
        },
      }
    },
  }
  const speaker: PackSpeaker = {
    context: context as unknown as AudioContext,
    reaching: undefined,
    activate() {},
    rest() {},
  }
  return {
    audio: packAudio(speaker, () => false),
    schedules,
    rips: () => schedules.filter((duration) => duration > 2 * grainSeconds),
    breakState: () => (brokenState = true),
    deliver: async () => {
      recording.resolve(new Response(new Uint8Array(0)))
      await ready.promise
      await new Promise((resolve) => setTimeout(resolve))
    },
    restore: () => request.mockRestore(),
  }
}

test("turning audio off and back on mid-tear skips muted movement and keeps one closing rip", async () => {
  const { audio, schedules, rips, deliver, restore } = fakeAudio()
  try {
    audio.activate()
    await deliver()
    audio.move(0.2, 100)
    expect(schedules.length).toBeGreaterThan(0)
    const first = schedules.length
    audio.toggle(true)
    audio.move(0.55, 200)
    audio.toggle(true)
    audio.move(0.55, 250)
    expect(schedules).toHaveLength(first)
    audio.move(0.99, 350)
    expect(rips()).toHaveLength(1)
    audio.toggle(true)
    audio.toggle(true)
    audio.move(1, 400)
    expect(rips()).toHaveLength(1)
  } finally {
    restore()
  }
})

test("a late recording plays only movement that follows it, including one closing rip", async () => {
  const { audio, schedules, rips, deliver, restore } = fakeAudio()
  try {
    audio.activate()
    audio.move(0.7, 500)
    expect(schedules).toHaveLength(0)
    await deliver()
    audio.move(0.7, 550)
    expect(schedules).toHaveLength(0)
    audio.move(0.9, 650)
    expect(schedules.length).toBeGreaterThan(0)
    audio.move(1, 750)
    audio.move(0.9, 800)
    audio.move(1, 850)
    expect(rips()).toHaveLength(1)
  } finally {
    restore()
  }
})

for (const action of ["tear", "reveal"] as const) {
  test(`an audio state error does not interrupt the ${action}`, async () => {
    const { audio, schedules, breakState, deliver, restore } = fakeAudio()
    try {
      audio.activate()
      await deliver()
      breakState()
      expect(() => (action === "tear" ? audio.move(0.4, 100) : audio.reveal("rare"))).not.toThrow()
      expect(schedules).toHaveLength(0)
    } finally {
      restore()
    }
  })
}
