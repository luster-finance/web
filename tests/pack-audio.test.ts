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
      expect(() =>
        action === "tear" ? audio.move(0.4, 100) : audio.reveal(performance.now()),
      ).not.toThrow()
      expect(schedules).toHaveLength(0)
    } finally {
      restore()
    }
  })
}

/** A page whose files arrive when the test says so. `requests` are the tiers and "recorded", in order. */
function fakePage({ failing = false, reduced = false, connected = true } = {}) {
  const requests: string[] = []
  const starts: number[] = []
  let stops = 0
  const recording = Promise.withResolvers<Response>()
  const request = spyOn(globalThis, "fetch").mockImplementation(((input: URL) => {
    const name = /([a-z]+)\.m4a/.exec(String(input))![1]!
    requests.push(name)
    if (name === "recorded") return recording.promise
    return Promise.resolve(new Response(new Uint8Array(1), { status: failing ? 404 : 200 }))
  }) as typeof fetch)
  const samples = new Float32Array(48_000)
  samples[0] = 0.6
  /** `from` is what each sound was started on. */
  const from: string[] = []
  const node = () => ({
    connect: <T>(next: T) => next,
    disconnect() {},
    gain: { setValueAtTime() {}, linearRampToValueAtTime() {} },
  })
  const makeContext = (name: string) =>
    ({
      state: "running",
      currentTime: 0,
      destination: {},
      decodeAudioData: async (data: ArrayBuffer) => {
        // As in a browser: the data is gone for the page at once, and data that is gone cannot be decoded.
        structuredClone(data, { transfer: [data] })
        await decoding
        return { duration: 5, sampleRate: 48_000, getChannelData: () => samples }
      },
      createGain: node,
      createBufferSource: () => ({
        ...node(),
        start(_when: number, offset: number) {
          starts.push(offset)
          from.push(name)
        },
        stop: () => stops++,
      }),
    }) as unknown as AudioContext
  let decoding: Promise<void> | undefined
  const speaker = {
    context: connected ? makeContext("first") : undefined,
    reaching: undefined as Promise<void> | undefined,
    activate() {},
    rest() {},
  }
  /** The press started a context that has no device yet. `reached` ends the wait: with one, or without. */
  function reachDevice() {
    const { promise, resolve } = Promise.withResolvers<void>()
    speaker.reaching = promise
    return (device: boolean) => {
      speaker.reaching = undefined
      if (device) speaker.context = makeContext("reached")
      resolve()
    }
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
  const audio = packAudio(speaker, () => reduced)
  return {
    audio,
    request,
    speaker,
    reachDevice,
    makeContext,
    from,
    holdDecoding(until: Promise<void>) {
      decoding = until
    },
    requests,
    starts,
    stops: () => stops,
    settle,
    /** The tear's own recording is over with. It does not matter here that it failed. */
    async tearLoaded() {
      recording.resolve(new Response(null, { status: 404 }))
      await settle()
    },
    restore: () => {
      audio.end()
      request.mockRestore()
    },
  }
}

test("only the drawn tier's sound loads, after the tear's and while no finger moves", async () => {
  const page = fakePage()
  const { audio, requests, starts, settle, restore } = page
  try {
    audio.activate()
    audio.expect("rare")
    await settle()
    expect(requests).toEqual(["recorded"])
    audio.still(false)
    await page.tearLoaded()
    expect(requests).toEqual(["recorded"])
    audio.still(true)
    await settle()
    expect(requests).toEqual(["recorded", "rare"])
    expect(starts).toHaveLength(0)
    audio.reveal(performance.now())
    expect(starts).toHaveLength(1)
  } finally {
    restore()
  }
})

test("a sound that arrives late or is turned on again joins where the picture is", async () => {
  const page = fakePage()
  const { audio, starts, stops, settle, restore } = page
  try {
    audio.activate()
    audio.expect("grail")
    audio.reveal(performance.now() - 2000)
    expect(starts).toHaveLength(0)
    await page.tearLoaded()
    expect(starts).toHaveLength(1)
    expect(starts[0]!).toBeGreaterThan(2)
    audio.toggle(true)
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(stops()).toBe(1)
    audio.toggle(true)
    await settle()
    expect(starts).toHaveLength(2)
    expect(starts[1]!).toBeGreaterThan(starts[0]!)
  } finally {
    restore()
  }
})

test("a sound turned off and on again while it is being read still plays, once", async () => {
  const page = fakePage()
  const { audio, requests, starts, settle, restore } = page
  const held = Promise.withResolvers<void>()
  try {
    page.holdDecoding(held.promise)
    audio.activate()
    audio.expect("grail")
    await page.tearLoaded()
    audio.reveal(performance.now())
    expect(requests).toEqual(["recorded", "grail"])
    audio.toggle(true)
    audio.toggle(true)
    await settle()
    expect(starts).toEqual([])
    held.resolve()
    await settle()
    expect(starts).toHaveLength(1)
    await poll()
    expect(starts).toHaveLength(1)
    expect(requests.filter((name) => name === "grail")).toHaveLength(1)
  } finally {
    restore()
  }
})

test("a sound that cannot be read leaves the reveal silent", async () => {
  const page = fakePage({ failing: true })
  const { audio, requests, starts, settle, restore } = page
  try {
    audio.activate()
    audio.expect("common")
    await page.tearLoaded()
    audio.reveal(performance.now())
    await settle()
    expect(requests).toEqual(["recorded", "common"])
    expect(starts).toHaveLength(0)
    expect(() => audio.leave()).not.toThrow()
  } finally {
    restore()
  }
})

test("reduced motion loads and plays nothing", async () => {
  const page = fakePage({ reduced: true })
  const { audio, requests, starts, restore } = page
  try {
    audio.activate()
    audio.expect("grail")
    await page.tearLoaded()
    audio.reveal(performance.now())
    expect(requests).toEqual([])
    expect(starts).toEqual([])
  } finally {
    restore()
  }
})

test("after Skip no sound loads or starts", async () => {
  const page = fakePage()
  const { audio, requests, starts, restore } = page
  try {
    audio.activate()
    await page.tearLoaded()
    audio.end()
    audio.expect("grail")
    audio.reveal(performance.now())
    await page.settle()
    expect(requests).toEqual(["recorded"])
    expect(starts).toEqual([])
  } finally {
    restore()
  }
})

const poll = () => new Promise((resolve) => setTimeout(resolve, 130))

test("a sound that is ready only as the page moves on to the result never starts", async () => {
  const page = fakePage()
  const { audio, requests, starts, restore } = page
  const decoding = Promise.withResolvers<void>()
  page.holdDecoding(decoding.promise)
  try {
    audio.activate()
    await page.tearLoaded()
    audio.expect("grail")
    await page.settle()
    expect(requests).toEqual(["recorded", "grail"])
    audio.reveal(performance.now())
    audio.leave()
    decoding.resolve()
    await poll()
    expect(starts).toEqual([])
  } finally {
    restore()
  }
})

test("a speaker that connects after the reveal began joins where the picture is", async () => {
  const page = fakePage({ connected: false })
  const { audio, requests, starts, restore } = page
  try {
    audio.activate()
    audio.expect("grail")
    audio.still(true)
    await page.settle()
    expect(requests).toEqual([])
    audio.reveal(performance.now() - 1000)
    expect(starts).toEqual([])
    page.speaker.context = page.makeContext("late")
    await poll()
    expect(requests).toEqual(["grail"])
    await poll()
    expect(page.from).toEqual(["late"])
    expect(starts[0]!).toBeGreaterThan(1)
  } finally {
    restore()
  }
})

test("a speaker that connects before the tear still loads the tear first, then the reveal", async () => {
  const page = fakePage({ connected: false })
  const { audio, requests, restore } = page
  try {
    audio.expect("rare")
    page.speaker.context = page.makeContext("late")
    audio.still(true)
    await page.settle()
    expect(requests).toEqual(["recorded"])
    await page.tearLoaded()
    expect(requests).toEqual(["recorded", "rare"])
  } finally {
    restore()
  }
})

test("a device reached before the tear loads the tear first, then the reveal, in time with it", async () => {
  const page = fakePage({ connected: false })
  const { audio, requests, starts, settle, restore } = page
  const reached = page.reachDevice()
  try {
    audio.activate()
    audio.expect("grail")
    audio.still(true)
    await settle()
    expect(requests).toEqual([])
    reached(true)
    await settle()
    expect(requests).toEqual(["recorded"])
    await page.tearLoaded()
    expect(requests).toEqual(["recorded", "grail"])
    audio.move(1, 300)
    audio.reveal(performance.now())
    expect(page.from).toEqual(["reached"])
    expect(starts).toHaveLength(1)
  } finally {
    restore()
  }
})

for (const moment of ["after the reveal began", "while the open pack waits for its coin"] as const)
  test(`a device reached ${moment} loads the reveal, and not the tear that is over`, async () => {
    const page = fakePage({ connected: false })
    const { audio, requests, starts, settle, restore } = page
    const reached = page.reachDevice()
    const begun = moment === "after the reveal began"
    try {
      audio.activate()
      audio.expect("grail")
      audio.move(0.5, 100)
      audio.move(1, 300)
      if (begun) audio.reveal(performance.now() - 1000)
      await settle()
      expect(requests).toEqual([])
      reached(true)
      await settle()
      expect(requests).toEqual(["grail"])
      if (!begun) audio.reveal(performance.now())
      await poll()
      expect(page.from).toEqual(["reached"])
      if (begun) expect(starts[0]!).toBeGreaterThan(1)
      expect(requests).toEqual(["grail"])
    } finally {
      restore()
    }
  })

test("a sound turned on for the first time during the reveal loads the reveal alone", async () => {
  const page = fakePage()
  const { audio, requests, starts, restore } = page
  try {
    audio.toggle(false)
    audio.activate()
    audio.expect("rare")
    audio.move(1, 300)
    audio.reveal(performance.now())
    expect(requests).toEqual([])
    audio.toggle(true)
    await poll()
    expect(requests).toEqual(["rare"])
    expect(starts).toHaveLength(1)
  } finally {
    if (!audio.enabled) audio.toggle(false)
    restore()
  }
})

test("a device that is never reached leaves the reveal silent to its end, and a later touch joins it", async () => {
  const page = fakePage({ connected: false })
  const { audio, requests, starts, restore } = page
  const reached = page.reachDevice()
  try {
    audio.activate()
    audio.expect("grail")
    audio.move(1, 300)
    audio.reveal(performance.now() - 1000)
    reached(false)
    await poll()
    expect(requests).toEqual([])
    expect(starts).toEqual([])
    // The next touch opens the device itself.
    page.speaker.context = page.makeContext("touched")
    await poll()
    await poll()
    expect(requests).toEqual(["grail"])
    expect(page.from).toEqual(["touched"])
    expect(() => {
      audio.leave()
      audio.end()
    }).not.toThrow()
  } finally {
    restore()
  }
})

test("the next opening takes the speaker, and neither sound reaches into the other", async () => {
  const old = fakePage()
  try {
    old.audio.activate()
    old.audio.expect("grail")
    await old.tearLoaded()
    old.audio.reveal(performance.now())
    expect(old.starts).toHaveLength(1)
  } finally {
    old.request.mockRestore()
  }
  const next = fakePage()
  try {
    // The page gives the context to the next opening while the old sound still plays.
    old.speaker.context = undefined
    next.audio.activate()
    next.audio.expect("rare")
    await next.tearLoaded()
    next.audio.reveal(performance.now())
    await poll()
    expect(old.stops()).toBe(1)
    old.audio.end()
    await poll()
    expect(old.starts).toHaveLength(1)
    expect(next.starts).toHaveLength(1)
    expect(next.stops()).toBe(0)
  } finally {
    next.restore()
  }
})

test("a sound still being read when the next opening takes the speaker never starts", async () => {
  const page = fakePage()
  const held = Promise.withResolvers<void>()
  try {
    page.holdDecoding(held.promise)
    page.audio.activate()
    page.audio.expect("grail")
    await page.tearLoaded()
    page.audio.reveal(performance.now())
    page.speaker.context = undefined
    held.resolve()
    await poll()
    expect(page.starts).toEqual([])
  } finally {
    page.restore()
  }
})

test("without a speaker to the end nothing loads, starts or throws", async () => {
  const page = fakePage({ connected: false })
  const { audio, requests, starts, restore } = page
  try {
    expect(() => {
      audio.activate()
      audio.expect("grail")
      audio.move(0.5, 100)
      audio.move(1, 300)
      audio.reveal(performance.now())
    }).not.toThrow()
    await poll()
    expect(() => {
      audio.leave()
      audio.end()
    }).not.toThrow()
    expect(requests).toEqual([])
    expect(starts).toEqual([])
  } finally {
    restore()
  }
})
