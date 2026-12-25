import { expect, test } from "bun:test"

import { revealStage } from "../src/edition/pack-opening/reveal-stage"

class ElementStub {
  className = ""
  children: ElementStub[] = []
  style = {}

  append(child: ElementStub) {
    this.children.push(child)
  }

  getContext() {
    return null
  }
}

class EffectStub {
  constructor(
    readonly target: ElementStub,
    public frames: Keyframe[],
  ) {}

  setKeyframes(frames: Keyframe[]) {
    this.frames = frames
  }
}

test("resizing at reveal start keeps the resumed light's position and updates its landing", () => {
  const animations: AnimationStub[] = []
  class AnimationStub {
    startTime = 0

    constructor(readonly effect: EffectStub) {
      animations.push(this)
    }

    cancel() {}
  }
  const globals = {
    document: { createElement: () => new ElementStub(), timeline: {} },
    HTMLAnchorElement: class {},
    Node: ElementStub,
    KeyframeEffect: EffectStub,
    Animation: AnimationStub,
    cancelAnimationFrame: () => {},
  }
  const previous = Object.keys(globals).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )
  const until = new AbortController()
  try {
    for (const [key, value] of Object.entries(globals))
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    const stage = revealStage(until.signal, () => true)
    const from = "translateY(234px) scale(1.039)"
    const to = "translateY(235px) scale(1)"
    stage.play("rare", 1000, { from, to: "translateY(234px) scale(1)", size: 0.53 }, until.signal)
    const rise = animations.find(
      ({ effect }) => Object.is(effect.target, stage.orb) && effect.frames[0]?.transform,
    )!
    expect(rise.effect.frames[0]?.transform).toBe(from)
    const frames = rise.effect.frames
    const startTime = rise.startTime

    stage.aim(to)

    expect(rise.effect.frames).toEqual([frames[0], { ...frames[1], transform: to }])
    expect(rise.startTime).toBe(startTime)
  } finally {
    until.abort()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})
