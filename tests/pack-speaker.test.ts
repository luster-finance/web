import { afterAll, beforeAll, expect, test } from "bun:test"

import { packSpeaker, preparePackAudio } from "../src/edition/pack-opening/audio-context"

class ControlledAudio {
  static created = 0
  static last?: ControlledAudio
  state: AudioContextState = "suspended"
  onstatechange?: () => void
  resumes = 0
  resumeWhen?: Promise<void>
  suspension?: ReturnType<typeof Promise.withResolvers<void>>

  constructor() {
    ControlledAudio.created++
    ControlledAudio.last = this
  }

  async resume() {
    this.resumes++
    if (this.resumeWhen) await this.resumeWhen
    this.state = "running"
  }

  async suspend() {
    this.suspension = Promise.withResolvers<void>()
    await this.suspension.promise
    this.state = "suspended"
    this.suspension = undefined
  }

  async finishSuspending() {
    this.suspension?.resolve()
    await Promise.resolve()
  }
}

let reducedMotion = false
const bindings = {
  AudioContext: ControlledAudio,
  matchMedia: () => ({ matches: reducedMotion }),
}
const originals = new Map(
  Object.keys(bindings).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]),
)

beforeAll(() => Object.assign(globalThis, bindings))
afterAll(() => {
  for (const [name, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else Reflect.deleteProperty(globalThis, name)
  }
})

test("a purchase gesture never creates a context", () => {
  const speaker = packSpeaker()
  speaker.activate(true)
  expect(ControlledAudio.created).toBe(0)
  expect(speaker.context).toBeUndefined()
  speaker.rest()
})

test("sound off and reduced motion never touch the audio device or session", () => {
  const originalSession = Object.getOwnPropertyDescriptor(navigator, "audioSession")
  let sessionReads = 0
  Object.defineProperty(navigator, "audioSession", {
    configurable: true,
    get() {
      sessionReads++
      return { type: "auto" }
    },
  })
  try {
    const speaker = packSpeaker()
    const access = () => ({ contexts: ControlledAudio.created, sessionReads })
    preparePackAudio(false)
    speaker.activate(false)
    speaker.start(false)
    expect(access()).toEqual({ contexts: 0, sessionReads: 0 })
    reducedMotion = true
    preparePackAudio(true)
    speaker.activate(true)
    speaker.start(true)
    expect(access()).toEqual({ contexts: 0, sessionReads: 0 })
  } finally {
    reducedMotion = false
    if (originalSession) Object.defineProperty(navigator, "audioSession", originalSession)
    else Reflect.deleteProperty(navigator, "audioSession")
  }
})

test("idle preparation sets ambient before creating one suspended context for the purchase", async () => {
  const originalSession = Object.getOwnPropertyDescriptor(navigator, "audioSession")
  const session = {
    set type(value: string) {
      expect(value).toBe("ambient")
      expect(ControlledAudio.created).toBe(0)
      configured = true
    },
  }
  let configured = false
  Object.defineProperty(navigator, "audioSession", { configurable: true, value: session })
  const speaker = packSpeaker()
  try {
    preparePackAudio(true)
    preparePackAudio(true)
    const audio = ControlledAudio.last!
    expect(configured).toBe(true)
    expect(ControlledAudio.created).toBe(1)
    expect(audio.resumes).toBe(0)
    expect(audio.state).toBe("suspended")
    expect(speaker.context).toBeUndefined()
    speaker.activate(true)
    expect(speaker.context as unknown).toBe(audio)
    expect(audio.resumes).toBe(1)
    expect(ControlledAudio.created).toBe(1)
  } finally {
    speaker.rest()
    await ControlledAudio.last?.finishSuspending()
    if (originalSession) Object.defineProperty(navigator, "audioSession", originalSession)
    else Reflect.deleteProperty(navigator, "audioSession")
  }
})

test("restarting during suspension requests resume synchronously and wins", async () => {
  const speaker = packSpeaker()
  speaker.activate(true)
  const context = speaker.context as unknown as ControlledAudio
  speaker.rest()
  const before = context.resumes
  try {
    expect(context.state).toBe("running")
    speaker.activate(true)
    expect(context.resumes).toBeGreaterThan(before)
    await context.finishSuspending()
    expect(context.state).toBe("running")
  } finally {
    await context.finishSuspending()
    speaker.rest()
    await context.finishSuspending()
  }
})

test("a previous pack's fade cannot suspend the next pack", async () => {
  const previous = packSpeaker()
  const next = packSpeaker()
  const fade = Promise.withResolvers<void>()
  previous.activate(true)
  previous.rest(fade.promise)
  next.activate(true)
  const context = next.context as unknown as ControlledAudio
  try {
    fade.resolve()
    await fade.promise
    expect(context.suspension).toBeUndefined()
    expect(context.state).toBe("running")
  } finally {
    next.rest()
    await context.finishSuspending()
  }
})

test("stopping before a late resume finishes leaves the context suspended", async () => {
  const old = packSpeaker()
  old.activate(true)
  const context = old.context as unknown as ControlledAudio
  old.rest()
  await context.finishSuspending()

  const permission = Promise.withResolvers<void>()
  context.resumeWhen = permission.promise
  const speaker = packSpeaker()
  speaker.activate(true)
  speaker.rest()
  await context.finishSuspending()
  permission.resolve()
  await permission.promise
  await Promise.resolve()
  context.resumeWhen = undefined
  await context.finishSuspending()
  expect(context.state).toBe("suspended")
})

test("a prepared context that the browser starts by itself is suspended until a purchase", async () => {
  const context = ControlledAudio.last!
  Object.assign(context, { state: "running" })
  context.onstatechange?.()
  await context.finishSuspending()
  expect(context.state).toBe("suspended")
})
