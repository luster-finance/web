import { describe, expect, test } from "bun:test"

import { findDrop, judgeDrop, type Picture, type Recording } from "../e2e/fade-paint"
import type { Frame } from "../e2e/motion-recorder"

const viewport = { width: 390, height: 664 }
const background = [255, 255, 255]
const header = 60
const tabs = 600

// A frame as the recorder reads it, with only what the decision uses.
const frame = (t: number, opacity: number, fadeTime: number | null, extra: Partial<Frame> = {}) =>
  ({
    t,
    opacity,
    fadeTime,
    filter: "none",
    heads: ["Coin"],
    opening: false,
    scrollY: 0,
    animation: "route-enter-coin-a 0.2s cubic-bezier(0.2, 0, 0, 1)",
    header: [0, 0, 390, header],
    tabs: [0, tabs, 390, 64],
    drawBar: [],
    ...extra,
  }) as Frame

// A 200 ms fade whose frame at index 4 falls to 0.41 as it ends.
const recording = (
  { opacity = 0.41, fadeTime = 199 as number | null, before = 0.999, next = 1 } = {},
  change?: (frames: Frame[]) => void,
): Recording => {
  const frames = [
    frame(0, 1, null, { heads: ["Market"], animation: "" }),
    frame(16, 0.4, 0),
    frame(116, 0.95, 100),
    frame(199, before, 183),
    frame(216, opacity, fadeTime),
    frame(232, next, null),
    frame(249, 1, null),
  ]
  change?.(frames)
  return { frames, fades: [200], starts: [{ name: "route-enter-coin-a" }] }
}

// The page painted at `strength` over white: rows of dark and coloured boxes, with the noise of a JPEG. `strengthAt`
// paints parts of it at another strength.
const picture = (
  number: number,
  strength: number,
  strengthAt: (x: number, y: number) => number = () => strength,
): Picture => {
  const { width, height } = viewport
  const rgb = new Uint8Array(width * height * 3)
  let seed = number * 7919
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const inside = x % 48 > 8 && y % 40 > 12
      const color = inside ? [40 + (x % 5) * 20, 90, 30 + (y % 7) * 15] : background
      const own = y < header || y >= tabs ? 1 : strengthAt(x, y)
      seed = (seed * 1103515245 + 12345) % 2147483648
      const noise = (seed / 2147483648 - 0.5) * 6
      for (let c = 0; c < 3; c++)
        rgb[(y * width + x) * 3 + c] = Math.min(
          255,
          Math.max(0, Math.round(background[c]! + (color[c]! - background[c]!) * own + noise)),
        )
    }
  return { number, width, height, rgb }
}

const judge = (
  { frames }: Recording,
  painted: number | ((x: number, y: number) => number),
  others = [picture(6, 1)],
) => {
  const shown =
    typeof painted === "number" ? picture(5, painted) : picture(5, 1, (x, y) => painted(x, y))
  return judgeDrop(frames, 4, [shown, ...others], viewport, background).verdict
}

describe("the number falls as the fade ends", () => {
  for (const fadeTime of [199, null])
    test(`at ${fadeTime} ms it is a candidate, and the picture decides`, () => {
      const fade = recording({ fadeTime })
      expect(findDrop(fade, "Coin")).toEqual({ at: 4, reason: null })
      expect(judge(fade, 1)).toBe("not fainter")
      for (const strength of [0.41, 0.9, 0.97]) expect(judge(fade, strength)).toBe("fainter")
    })

  // The opacities of CI run 51533229461: 0.403624 is near the fade's start, and no recorded frame had it.
  test("the value it falls to does not matter", () => {
    for (const opacity of [0, 0.403624, 0.405388, 0.7, 0.95]) {
      const fade = recording({ before: 0.998089, opacity })
      expect(findDrop(fade, "Coin")).toEqual({ at: 4, reason: null })
      expect(judge(fade, 1)).toBe("not fainter")
      expect(judge(fade, 0.41)).toBe("fainter")
    }
  })

  // Every failure of comparison run 51539291589, as recorded: time, opacity and the fade's clock up to the next frame. A
  // slow runner skips much of a fade, so the frame before can be far from its end.
  const menu = "route-enter-menu-a 0.4s ease"
  const seen: [string, number, [number, number, number | null][]][] = [
    [
      "wave 2-0",
      400,
      [
        [253, 0.566903, 76],
        [525, 0.994353, 349],
        [717, 0.563504, null],
        [846, 1, null],
      ],
    ],
    [
      "wave 11-0",
      200,
      [
        [132, 0.453904, 15],
        [206, 0.90625, 89],
        [316, 0.445847, 198],
        [322, 1, null],
      ],
    ],
    [
      "wave 3-2, a menu",
      400,
      [
        [23, 0.4, 0],
        [156, 0.744625, 132],
        [459, 0.741933, null],
        [549, 1, null],
      ],
    ],
    [
      "wave 3-2, a cut",
      200,
      [
        [162, 0.445847, 14],
        [256, 0.942018, 109],
        [347, 0.438601, 199],
        [363, 1, null],
      ],
    ],
    [
      "wave 3-2, Back",
      200,
      [
        [321, 0.993965, 167],
        [340, 0.998978, 186],
        [354, 0.780241, 199],
        [371, 1, null],
      ],
    ],
  ]
  for (const [name, duration, rows] of seen)
    test(`${name}: a real failure is a candidate, and a faint picture still fails`, () => {
      const frames = rows.map(([t, opacity, fadeTime], index) =>
        frame(t, opacity, fadeTime, {
          // The menu's opening screen gave way right after the fallen frame of wave 2-0.
          ...(duration === 400 && { animation: menu, opening: name === "wave 2-0" && index < 3 }),
        }),
      )
      expect(findDrop({ frames, fades: [duration], starts: [{ name }] }, "Coin")).toEqual({
        at: 2,
        reason: null,
      })
      const verdict = (strength: number) =>
        judgeDrop(frames, 2, [picture(3, strength), picture(4, 1)], viewport, background).verdict
      expect(verdict(1)).toBe("not fainter")
      expect(verdict(rows[2]![1] - 0.05)).toBe("fainter")
    })

  // The values of CI run 51717910389 (#144): a wide window's 120 ms fade, with only two frames painted while it ran.
  test("a wide window's 120 ms fade: the real failure is a candidate, and a faint picture still fails", () => {
    const wide = { animation: "route-enter-a 0.12s cubic-bezier(0.23, 1, 0.32, 1)" }
    const frames = [
      frame(500, 1, null, { heads: ["Market"], animation: "", opening: true }),
      frame(569, 0.761332, 19, wide),
      frame(669, 0.747985, 119, wide),
      frame(754, 1, null, wide),
      frame(814, 1, null, wide),
    ]
    expect(findDrop({ frames, fades: [120], starts: [{ name: "route-enter-a" }] }, "Coin")).toEqual(
      { at: 2, reason: null },
    )
    const verdict = (strength: number) =>
      judgeDrop(frames, 2, [picture(3, strength), picture(4, 1)], viewport, background).verdict
    expect(verdict(1)).toBe("not fainter")
    // The limit is 0.02 below the strongest frame before it, here 0.741.
    expect(verdict(0.7)).toBe("fainter")
  })

  test("a page that still grows stronger is not fainter", () => {
    const fade = recording({ before: 0.983 })
    expect(findDrop(fade, "Coin")).toEqual({ at: 4, reason: null })
    expect(judge(fade, 0.99)).toBe("not fainter")
    expect(judge(fade, 0.94)).toBe("fainter")
  })

  test("a picture from during the fade says nothing about full strength", () => {
    // Its number is 0.999, but it still shows the page at 0.56, so a page at 0.9 would look stronger.
    expect(judge(recording(), 0.9, [picture(4, 0.56)])).toBe("not comparable")
    expect(judge(recording(), 0.9, [picture(4, 0.56), picture(6, 1)])).toBe("fainter")
  })

  test("a picture after the fade that is still behind leaves no answer", () => {
    // Every picture shows the frame before its own, so the faint frame 5 is in picture 6 and picture 5 looks whole.
    expect(judge(recording(), 1, [picture(4, 0.95), picture(6, 0.41), picture(7, 1)])).toBe(
      "not comparable",
    )
    expect(judge(recording(), 0.9, [picture(6, 0.56), picture(7, 1)])).toBe("not comparable")
    expect(judge(recording(), 0.9, [picture(6, 0.56)])).toBe("not comparable")
  })

  test("the page may replace its opening screen right after the fade", () => {
    const fade = recording({}, (frames) => (frames[4]!.opening = true))
    expect(judge(fade, 1)).toBe("not fainter")
    expect(judge(fade, 0.9)).toBe("fainter")
  })

  test("half of the page alone dimmed is fainter", () => {
    expect(judge(recording(), (x) => (x < 195 ? 0.41 : 1))).toBe("fainter")
    expect(judge(recording(), (_, y) => (y > 330 ? 0.9 : 1))).toBe("fainter")
  })

  for (const [part, gone] of [
    ["the left half", (x: number) => x < 195],
    ["the left three quarters", (x: number) => x < 292],
    ["the lower half", (_: number, y: number) => y > 330],
    ["the whole page", () => true],
  ] as const)
    test(`${part} gone is fainter`, () => {
      expect(judge(recording(), (x, y) => (gone(x, y) ? 0 : 1))).toBe("fainter")
    })

  test("a small placeholder that pulses on its own is not the page", () => {
    for (const strength of [0.7, 0])
      expect(judge(recording(), (x, y) => (x < 150 && y > 480 ? strength : 1))).toBe("not fainter")
  })

  // The left part shows a striped screen as dark as the page itself.
  const striped = (width: number) => {
    const shown = picture(5, 1)
    for (let y = header; y < tabs; y++)
      for (let x = 0; x < width; x++)
        shown.rgb.fill(
          y % 24 < 12 ? 0 : 255,
          (y * shown.width + x) * 3,
          (y * shown.width + x) * 3 + 3,
        )
    return shown
  }

  test("another screen in a quarter of the page or more cannot be compared", () => {
    const { frames } = recording()
    const verdict = (width: number) =>
      judgeDrop(frames, 4, [striped(width), picture(6, 1)], viewport, background).verdict
    expect(verdict(195)).toBe("not comparable")
    expect(verdict(48)).toBe("not fainter")
  })

  test("the faintest of the frame's pictures counts", () => {
    expect(judge(recording(), 1, [picture(5, 0.41), picture(6, 1)])).toBe("fainter")
  })

  test("without a picture of the frame, or one to compare with, there is no answer", () => {
    const { frames } = recording()
    const only = (...pictures: Picture[]) =>
      judgeDrop(frames, 4, pictures, viewport, background).verdict
    expect(only(picture(4, 1), picture(6, 1))).toBe("no picture")
    expect(only(picture(5, 1))).toBe("not comparable")
    // Market is another page, and a blank picture shows nothing to measure.
    expect(only(picture(5, 1), picture(1, 1))).toBe("not comparable")
    expect(only(picture(5, 0), picture(6, 0))).toBe("not comparable")
  })
})

describe("a fall of another kind is not a candidate", () => {
  const reason = (fade: Recording) => findDrop(fade, "Coin")?.reason

  test("no fall at all, or one within the wobble", () => {
    expect(findDrop(recording({ opacity: 1 }), "Coin")).toBeNull()
    expect(findDrop(recording({ opacity: 0.9985 }), "Coin")).toBeNull()
  })

  test("two frames", () => {
    expect(reason(recording({ next: 0.41 }))).toMatch(/2 frames/)
  })

  test("a second fade", () => {
    expect(reason({ ...recording({ fadeTime: 0 }), fades: [200, 200] })).toMatch(/fade/)
    expect(reason(recording({ fadeTime: 0 }))).toMatch(/went back/)
    const other = recording({}, (frames) => (frames[4]!.animation = "route-enter-coin-b 0.2s"))
    expect(reason(other)).toMatch(/another fade/)
  })

  test("in the middle of the fade", () => {
    const middle = (fadeTime: number | null) =>
      recording({ fadeTime, before: 0.8 }, (frames) => {
        frames[2] = frame(66, 0.7, 50)
        frames[3] = frame(100, 0.8, 84)
        frames[4]!.t = 116
      })
    expect(reason(middle(100))).toMatch(/at 100 of 200 ms/)
    expect(reason(middle(null))).toMatch(/at 100 of 200 ms/)
  })

  test("the page is not whole in the next frame", () => {
    expect(reason(recording({ next: 0.9995 }))).toMatch(/full strength/)
    const blurred = recording({}, (frames) => (frames[5]!.filter = "blur(1px)"))
    expect(reason(blurred)).toMatch(/full strength/)
    const cut = recording({}, (frames) => frames.splice(5))
    expect(reason(cut)).toMatch(/full strength/)
  })
})
