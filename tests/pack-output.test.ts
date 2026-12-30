import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test"

import { packAudio } from "../src/edition/pack-opening/tear-sound/pack-audio"

type Speakers = typeof import("../src/edition/pack-opening/audio-context")

/** A browser that can start a context without a device and move it to one. */
class SwitchingAudio {
  static made: SwitchingAudio[] = []
  static beforeSwitch?: () => void
  /** What the browser makes of a request for no device. */
  static silence: "none" | "ignored" | "refused" = "none"
  state: AudioContextState = "suspended"
  onstatechange?: () => void
  output: "none" | "device"
  resumes = 0
  switched = Promise.withResolvers<void>()

  constructor(options?: { sinkId?: { type: string } }) {
    if (options && SwitchingAudio.silence === "refused") throw new TypeError("Unknown sink")
    this.output = options?.sinkId?.type === "none" ? "none" : "device"
    SwitchingAudio.made.push(this)
  }
  get sinkId() {
    if (this.output === "device" || SwitchingAudio.silence === "ignored") return ""
    return { type: "none" }
  }
  async resume() {
    this.resumes++
    if (this.state === "closed") throw new Error("Closed")
    this.state = "running"
  }
  async suspend() {
    this.state = "suspended"
  }
  async close() {
    this.state = "closed"
  }
  setSinkId(id: string) {
    expect(id).toBe("")
    SwitchingAudio.beforeSwitch?.()
    return this.switched.promise.then(() => {
      this.output = "device"
    })
  }
}

const { made } = SwitchingAudio
const names = ["AudioContext", "matchMedia", "requestAnimationFrame"] as const
const originals = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name))
let reduced = false
let visits = 0
/** The module keeps one context for the page, so each test opens a page of its own. */
const visit = () =>
  import(`../src/edition/pack-opening/audio-context?visit=${++visits}`) as Promise<Speakers>
const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

beforeEach(() => {
  made.length = 0
  SwitchingAudio.beforeSwitch = undefined
  SwitchingAudio.silence = "none"
  reduced = false
  jest.useFakeTimers()
  Object.assign(globalThis, {
    AudioContext: SwitchingAudio,
    matchMedia: () => ({ matches: reduced }),
    requestAnimationFrame: (frame: () => void) => queueMicrotask(frame),
  })
})
afterEach(() => {
  jest.useRealTimers()
  names.forEach((name, i) => {
    const original = originals[i]
    if (original) Object.defineProperty(globalThis, name, original)
    else Reflect.deleteProperty(globalThis, name)
  })
})

test("the press starts a context without a device and hands it over once it has one", async () => {
  const { packSpeaker } = await visit()
  const speaker = packSpeaker()
  speaker.activate(true)
  expect(made).toHaveLength(1)
  expect(made[0]).toMatchObject({ output: "none", resumes: 1 })
  expect(speaker.context).toBeUndefined()
  made[0].switched.resolve()
  await settle()
  expect(speaker.context as unknown).toBe(made[0])
  expect(made[0].output).toBe("device")
  jest.advanceTimersByTime(60_000)
  expect(made[0].state).toBe("running")
})

for (const failure of ["is refused", "throws", "never ends"] as const)
  test(`when the switch ${failure}, the next touch opens the device itself`, async () => {
    const { packSpeaker } = await visit()
    const speaker = packSpeaker()
    if (failure === "throws")
      SwitchingAudio.beforeSwitch = () => {
        throw new Error("No device")
      }
    speaker.activate(true)
    if (failure === "is refused") made[0].switched.reject(new Error("No device"))
    if (failure === "never ends") jest.advanceTimersByTime(5_000)
    await settle()
    expect(made[0].state).toBe("closed")
    expect(speaker.context).toBeUndefined()
    expect(speaker.reaching).toBeUndefined()
    speaker.activate(true)
    await settle()
    expect(made).toHaveLength(2)
    expect(speaker.context as unknown).toBe(made[1])
    expect(made[1]).toMatchObject({ output: "device", state: "running" })
    // The first switch may still end.
    made[0].switched.resolve()
    await settle()
    expect(speaker.context as unknown).toBe(made[1])
    expect(made.filter(({ state }) => state === "running")).toHaveLength(1)
  })

test("a touch before the switch ends waits for the device without a second context", async () => {
  const { packSpeaker } = await visit()
  const speaker = packSpeaker()
  speaker.activate(true)
  speaker.activate(true)
  expect(made).toHaveLength(1)
  expect(speaker.context).toBeUndefined()
  made[0].switched.resolve()
  await settle()
  expect(speaker.context as unknown).toBe(made[0])
})

test("leaving or turning the sound off during the switch leaves nothing running", async () => {
  const { packSpeaker } = await visit()
  const speaker = packSpeaker()
  speaker.activate(true)
  speaker.rest()
  await settle()
  expect(made[0].state).toBe("suspended")
  // Chrome starts a context again when a switch that began while it ran ends.
  made[0].switched.resolve()
  await settle()
  Object.assign(made[0], { state: "running" })
  made[0].onstatechange?.()
  await settle()
  expect(made[0].state).toBe("suspended")
  const next = packSpeaker()
  next.activate(true)
  await settle()
  expect(made).toHaveLength(1)
  expect(next.context as unknown).toBe(made[0])
  expect(made[0].state).toBe("running")
})

test("a context that a speaker has handed out is never replaced", async () => {
  const { packSpeaker } = await visit()
  const speaker = packSpeaker()
  speaker.activate(true)
  made[0].switched.resolve()
  await settle()
  const { context } = speaker
  expect(context as unknown).toBe(made[0])
  // Past the time a switch may take.
  jest.advanceTimersByTime(60_000)

  speaker.rest()
  await settle()
  expect(made[0].state).toBe("suspended")
  speaker.activate(true)
  await settle()
  expect(speaker.context).toBe(context)
  expect(made[0].state).toBe("running")

  // Chrome suspends a context that lost its last device.
  Object.assign(made[0], { state: "suspended" })
  made[0].onstatechange?.()
  expect(speaker.context).toBe(context)
  speaker.activate(true)
  await settle()
  expect(speaker.context).toBe(context)
  expect(made[0].state).toBe("running")

  const next = packSpeaker()
  next.activate(true)
  speaker.rest()
  await settle()
  expect(next.context).toBe(context)
  expect(made[0].state).toBe("running")
  expect(made).toHaveLength(1)
})

for (const silence of ["ignored", "refused"] as const)
  test(`where a context without a device is ${silence}, the press opens the device itself`, async () => {
    SwitchingAudio.silence = silence
    const { packSpeaker } = await visit()
    const speaker = packSpeaker()
    speaker.activate(true)
    await settle()
    const audio = made.at(-1)!
    expect(speaker.context as unknown).toBe(audio)
    expect(audio).toMatchObject({ output: "device", state: "running" })
    expect(made.filter((other) => other !== audio && other.state !== "closed")).toHaveLength(0)
    const { length } = made
    speaker.activate(true)
    expect(made).toHaveLength(length)
  })

test("the preparation opens nothing while the sound is off or motion is reduced", async () => {
  const { preparePackAudio } = await visit()
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  let saved = "off"
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: () => saved },
  })
  try {
    preparePackAudio()
    expect(made).toHaveLength(0)
    saved = "on"
    reduced = true
    preparePackAudio()
    expect(made).toHaveLength(0)
    reduced = false
    preparePackAudio()
    expect(made).toHaveLength(1)
  } finally {
    if (storage) Object.defineProperty(globalThis, "localStorage", storage)
    else Reflect.deleteProperty(globalThis, "localStorage")
  }
})

/** A pack touched for the first time while its context still plays to no device. */
async function grabbedPack() {
  const { packSpeaker } = await visit()
  const request = spyOn(globalThis, "fetch").mockReturnValue(new Promise<Response>(() => {}))
  const speaker = packSpeaker()
  const audio = packAudio(speaker, () => reduced)
  audio.activate()
  return {
    packSpeaker,
    audio,
    request,
    loads: async () => {
      await settle()
      jest.advanceTimersByTime(1)
      await settle()
      return request.mock.calls.length
    },
  }
}

test("a pack held since before the switch loads its recording once the switch ends", async () => {
  const { audio, request, loads } = await grabbedPack()
  try {
    audio.prepare()
    expect(await loads()).toBe(0)
    made[0].switched.resolve()
    expect(await loads()).toBe(1)
    audio.activate()
    expect(await loads()).toBe(1)
  } finally {
    request.mockRestore()
  }
})

for (const [change, apply] of Object.entries({
  "the sound is turned off": ({ audio }) => audio.toggle(true),
  "motion is reduced": () => (reduced = true),
  "a newer pack takes the sound": ({ packSpeaker }) => packSpeaker().activate(true),
  "the pack closes": ({ audio }) => audio.silence(),
} satisfies Record<string, (pack: Awaited<ReturnType<typeof grabbedPack>>) => unknown>))
  test(`a switch that ends after ${change} loads nothing`, async () => {
    const pack = await grabbedPack()
    try {
      apply(pack)
      made[0].switched.resolve()
      expect(await pack.loads()).toBe(0)
    } finally {
      pack.request.mockRestore()
    }
  })

test("turning the sound off and on during the switch loads the recording once", async () => {
  const { audio, request, loads } = await grabbedPack()
  try {
    audio.toggle(true)
    audio.toggle(true)
    made[0].switched.resolve()
    expect(await loads()).toBe(1)
  } finally {
    request.mockRestore()
  }
})

for (const failure of ["is refused", "throws", "never ends"] as const)
  test(`after a switch that ${failure}, the next touch loads the recording`, async () => {
    if (failure === "throws")
      SwitchingAudio.beforeSwitch = () => {
        throw new Error("No device")
      }
    const { audio, request, loads } = await grabbedPack()
    try {
      if (failure === "is refused") made[0].switched.reject(new Error("No device"))
      if (failure === "never ends") jest.advanceTimersByTime(5_000)
      expect(await loads()).toBe(0)
      audio.activate()
      expect(made).toHaveLength(2)
      expect(await loads()).toBe(1)
    } finally {
      request.mockRestore()
    }
  })
