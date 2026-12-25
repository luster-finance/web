import { afterAll, beforeAll, expect, test } from "bun:test"

import { packSpeaker } from "../src/edition/pack-opening/audio-context"

class ControlledAudio {
  static created = 0
  state: AudioContextState = "suspended"
  onstatechange?: () => void
  resumes = 0
  resumeWhen?: Promise<void>
  suspension?: ReturnType<typeof Promise.withResolvers<void>>

  constructor() {
    ControlledAudio.created++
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
    speaker.activate(false)
    expect(access()).toEqual({ contexts: 0, sessionReads: 0 })
    reducedMotion = true
    speaker.activate(true)
    expect(access()).toEqual({ contexts: 0, sessionReads: 0 })
  } finally {
    reducedMotion = false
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

test("a context that starts again without a purchase is suspended", async () => {
  const speaker = packSpeaker()
  speaker.activate(true)
  const context = speaker.context as unknown as ControlledAudio
  speaker.rest()
  await context.finishSuspending()
  await context.resume()
  context.onstatechange?.()
  await context.finishSuspending()
  expect(context.state).toBe("suspended")
})

test("a context that loses its device plays again from the next touch", async () => {
  const speaker = packSpeaker()
  speaker.activate(true)
  const context = speaker.context as unknown as ControlledAudio
  Object.assign(context, { state: "suspended" })
  context.onstatechange?.()
  speaker.activate(true)
  await Promise.resolve()
  expect(speaker.context as unknown).toBe(context)
  expect(context.state).toBe("running")
  speaker.rest()
  await context.finishSuspending()
})
