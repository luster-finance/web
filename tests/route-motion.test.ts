import { describe, expect, test } from "bun:test"

import {
  chooseRouteMotion,
  landsOnMarketTop,
  type Screen,
  type Travel,
} from "../src/route-motion.ts"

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
  test("menu presses fade at every width, also from a coin", () => {
    for (const screen of [phone, desktop]) {
      expect(motion("/", "/market", menu, screen)).toBe("menu-fade")
      expect(motion("/market", "/profile", menu, screen)).toBe("menu-fade")
      expect(motion("/coins/5", "/market", menu, screen)).toBe("menu-fade")
    }
  })

  test("history between menu pages uses the menu entrance", () => {
    expect(motion("/profile", "/", back, phone)).toBe("menu-fade")
    expect(motion("/", "/market", forward, desktop)).toBe("menu-fade")
  })

  test("Back and the body link from a coin show Market at full strength, without a slide", () => {
    for (const screen of [phone, desktop]) {
      expect(motion("/coins/51", "/market", back, screen)).toBe("none")
      expect(motion("/coins/51", "/market", push, screen)).toBe("none")
    }
  })

  test("only a coin's body link returns to the top of Market", () => {
    const lands = (from: string, to: string, travel: Travel) =>
      landsOnMarketTop(
        new URL(from, "https://luster.test"),
        new URL(to, "https://luster.test"),
        travel,
      )
    expect(lands("/coins/51", "/market?lang=ja", push)).toBe(true)
    // History restores its own position and a menu press has scrolled already.
    for (const travel of [back, forward, menu])
      expect(lands("/coins/51", "/market", travel)).toBe(false)
    expect(lands("/market", "/coins/51", push)).toBe(false)
    expect(lands("/coins/51", "/", push)).toBe(false)
  })

  test("a phone fades a new Market coin and slides Gacha opens, returns and coin history", () => {
    expect(motion("/market", "/coins/5", push, phone)).toBe("coin-fade")
    expect(motion("/?lang=ja", "/coins/5?lang=ja", push, phone)).toBe("open")
    expect(motion("/coins/5", "/", back, phone)).toBe("back")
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
    expect(motion("/", "/market", menu, { ...desktop, viewTransitions: false })).toBe("none")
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
