import { describe, expect, test } from "bun:test"

import { chooseRouteMotion, type Screen, type Travel } from "../src/route-motion.ts"

const phone: Screen = { narrow: true, reduced: false, viewTransitions: true }
const desktop: Screen = { ...phone, narrow: false }
const push: Travel = { kind: "push" }
const menu: Travel = { kind: "menu" }
const back: Travel = { kind: "traverse", back: true, native: false }
const forward: Travel = { kind: "traverse", back: false, native: false }
const motion = (from: string, to: string, travel: Travel, screen: Screen) =>
  chooseRouteMotion(
    new URL(from, "https://luster.test"),
    new URL(to, "https://luster.test"),
    travel,
    screen,
  )

describe("route motion", () => {
  test("menu presses and history follow tab order at every width", () => {
    for (const screen of [phone, desktop]) {
      expect(motion("/", "/market", menu, screen)).toBe("tab-forward")
      expect(motion("/market", "/profile", back, screen)).toBe("tab-forward")
      expect(motion("/profile", "/", forward, screen)).toBe("tab-back")
      expect(motion("/coins/5", "/market", menu, screen)).toBe("tab-fade")
      expect(motion("/coins/5", "/market", { kind: "menu", origin: "/" }, screen)).toBe(
        "tab-forward",
      )
    }
  })

  test("a phone slides a coin and its Gacha or Market list in the direction of travel", () => {
    expect(motion("/market", "/coins/5", push, phone)).toBe("open")
    expect(motion("/?lang=ja", "/coins/5?lang=ja", push, phone)).toBe("open")
    expect(motion("/coins/5", "/market", push, phone)).toBe("back")
    expect(motion("/coins/5", "/market", back, phone)).toBe("back")
    expect(motion("/market", "/coins/5", forward, phone)).toBe("open")
    // Back to a coin from a list reached by its back link still moves backwards.
    expect(motion("/market", "/coins/5", back, phone)).toBe("back")
    // Without the Navigation API the destination decides.
    const unknown: Travel = { kind: "traverse", back: null, native: false }
    expect(motion("/coins/5", "/", unknown, phone)).toBe("back")
  })

  test("a wider window fades a coin and its list; Profile and coin to coin fade too", () => {
    expect(motion("/market", "/coins/5", push, desktop)).toBe("fade")
    expect(motion("/coins/5", "/", back, desktop)).toBe("fade")
    expect(motion("/profile", "/coins/5", push, phone)).toBe("fade")
    expect(motion("/coins/5", "/coins/6", push, phone)).toBe("fade")
  })

  test("nothing moves for reduced motion, a browser without View Transitions or iOS's own swipe", () => {
    expect(motion("/", "/market", menu, { ...desktop, reduced: true })).toBe("none")
    expect(motion("/market", "/coins/5", push, { ...phone, reduced: true })).toBe("none")
    expect(motion("/", "/market", menu, { ...desktop, viewTransitions: false })).toBe("fade")
    expect(motion("/market", "/coins/5", push, { ...phone, viewTransitions: false })).toBe("none")
    const swipe: Travel = { kind: "traverse", back: true, native: true }
    expect(motion("/coins/5", "/market", swipe, phone)).toBe("none")
    expect(motion("/market", "/", swipe, desktop)).toBe("none")
  })

  test("the same page, another site or a review screen does not move", () => {
    expect(motion("/market", "/market?lang=ja", push, desktop)).toBe("none")
    expect(motion("/market", "https://example.com/", push, desktop)).toBe("none")
    expect(motion("/", "/market?review=1", push, desktop)).toBe("none")
    expect(motion("/", "/trade-demo", push, desktop)).toBe("none")
  })
})
