import { expect, test } from "bun:test"

import { tellAfterPackExit } from "../src/edition/pack-reveal"

test("announces a refused purchase when the opening module failed to load", () => {
  expect(tellAfterPackExit({ failed: true })).toBe(true)
})

test("announces a failed purchase even if the pack was already closing", () => {
  expect(tellAfterPackExit({ failed: true, reason: "closed" })).toBe(true)
})

test("closing a pack with a result still pending does not announce a failure", () => {
  expect(tellAfterPackExit({ failed: false, reason: "closed" })).toBe(false)
})
