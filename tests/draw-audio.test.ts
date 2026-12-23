import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test"

import { prepareDrawAudio } from "../src/edition/draw-audio"
import * as audio from "../src/edition/pack-opening/audio-context"

const names = ["window", "document", "requestIdleCallback", "cancelIdleCallback"] as const
const originals = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name))
let idle = new Map<number, () => void>()
let page = new EventTarget()
let animations: object[] = []
let prepare: ReturnType<typeof spyOn<typeof audio, "preparePackAudio">>

beforeEach(() => {
  jest.useFakeTimers()
  prepare = spyOn(audio, "preparePackAudio").mockImplementation(() => {})
  idle = new Map()
  animations = []
  let handles = 0
  const requestIdleCallback = (task: () => void) => {
    idle.set(++handles, task)
    return handles
  }
  page = Object.assign(new EventTarget(), { requestIdleCallback })
  Object.assign(globalThis, {
    window: page,
    document: { readyState: "complete", getAnimations: () => animations },
    requestIdleCallback,
    cancelIdleCallback: (handle: number) => idle.delete(handle),
  })
})
afterEach(() => {
  prepare.mockRestore()
  jest.useRealTimers()
  names.forEach((name, i) => {
    const original = originals[i]
    if (original) Object.defineProperty(globalThis, name, original)
    else Reflect.deleteProperty(globalThis, name)
  })
})

const runIdle = () => {
  const tasks = [...idle.values()]
  idle.clear()
  for (const task of tasks) task()
}

test("a quiet page prepares the sound once and stops watching", () => {
  prepareDrawAudio(new AbortController().signal)
  jest.advanceTimersByTime(400)
  runIdle()
  expect(prepare).toHaveBeenCalledTimes(1)
  page.dispatchEvent(new Event("pointerup"))
  expect(jest.getTimerCount()).toBe(0)
})

test("a press holds the preparation back until it ends", () => {
  prepareDrawAudio(new AbortController().signal)
  page.dispatchEvent(new Event("pointerdown"))
  // A finger that rests on the page, and one that then moves.
  jest.advanceTimersByTime(5_000)
  page.dispatchEvent(new Event("pointermove"))
  jest.advanceTimersByTime(5_000)
  runIdle()
  expect(prepare).not.toHaveBeenCalled()
  page.dispatchEvent(new Event("pointerup"))
  jest.advanceTimersByTime(400)
  runIdle()
  expect(prepare).toHaveBeenCalledTimes(1)
})

test("motion on the page starts the quiet time again", () => {
  const motion = {
    pending: false,
    playState: "running",
    effect: { getComputedTiming: () => ({ endTime: 300 }) },
  }
  animations = [motion]
  prepareDrawAudio(new AbortController().signal)
  jest.advanceTimersByTime(400)
  runIdle()
  expect(prepare).not.toHaveBeenCalled()
  motion.playState = "finished"
  jest.advanceTimersByTime(399)
  expect(idle.size).toBe(0)
  jest.advanceTimersByTime(1)
  runIdle()
  expect(prepare).toHaveBeenCalledTimes(1)
})

for (const moment of ["before it starts", "during the quiet time", "before the idle task"] as const)
  test(`leaving the page ${moment} prepares nothing and leaves nothing behind`, () => {
    const visit = new AbortController()
    if (moment === "before it starts") visit.abort()
    prepareDrawAudio(visit.signal)
    if (moment === "before the idle task") {
      jest.advanceTimersByTime(400)
      expect(idle.size).toBe(1)
    }
    visit.abort()
    // A listener that stayed would start the quiet time again.
    page.dispatchEvent(new Event("pointerup"))
    expect(jest.getTimerCount()).toBe(0)
    expect(idle.size).toBe(0)
    jest.advanceTimersByTime(60_000)
    runIdle()
    expect(prepare).not.toHaveBeenCalled()
  })
