import { expect, test } from "bun:test"

import { tearEngine, type Voice } from "../src/edition/pack-opening/tear-sound/engine"
import { grainCount } from "../src/edition/pack-opening/tear-sound/material"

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
