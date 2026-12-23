import { afterEach, beforeEach, expect, jest, test } from "bun:test"

type Speakers = typeof import("../src/edition/pack-opening/audio-context")

/** A browser that can start a context without a device and move it to one. */
class SwitchingAudio {
  static made: SwitchingAudio[] = []
  static beforeSwitch?: () => void
  state: AudioContextState = "suspended"
  onstatechange?: () => void
  output: "none" | "device"
  resumes = 0
  switched = Promise.withResolvers<void>()

  constructor(options?: { sinkId?: { type: string } }) {
    this.output = options?.sinkId?.type === "none" ? "none" : "device"
    SwitchingAudio.made.push(this)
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
const names = ["AudioContext", "matchMedia"] as const
const originals = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name))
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
  jest.useFakeTimers()
  Object.assign(globalThis, {
    AudioContext: SwitchingAudio,
    matchMedia: () => ({ matches: false }),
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
