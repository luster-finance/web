import { afterEach, beforeEach, expect, test } from "bun:test"

import type { DrawAccount } from "../src/edition/draw-intent"
import { heldOpening, holdOpening, noPress, openingAccount } from "../src/menu-press"

const { window: savedWindow, Element: savedElement } = globalThis
class DrawLink {
  constructor(readonly selector = "a[data-free-draw]") {}
  closest(selector: string) {
    return selector === this.selector ? this : null
  }
}
beforeEach(() => {
  Object.assign(globalThis, { window: new EventTarget(), Element: DrawLink })
  openingAccount(null)
})
afterEach(() => {
  window.dispatchEvent(new Event("blur"))
  Object.assign(globalThis, { window: savedWindow, Element: savedElement })
})

const pointer = { isPrimary: true, button: 0, pointerId: 1, pointerType: "mouse" }
const press = (over: object = {}) =>
  holdOpening({ ...pointer, target: new DrawLink(), ...over } as never)
const send = (type: string, over: object = {}) =>
  window.dispatchEvent(Object.assign(new Event(type), pointer, over))
const alice = { user: "alice", address: "A" }

for (const [name, over] of [
  ["another button of the mouse", { button: 2 }],
  ["a second finger", { isPrimary: false }],
  ["another control", { target: new DrawLink("button") }],
] as const)
  test(`${name} holds no opening screen`, () => {
    press(over)
    expect(heldOpening().active).toBe(false)
  })

test("an opening screen stays until the click that follows the release", async () => {
  press()
  send("pointermove", { buttons: 1 })
  send("pointerup", { pointerId: 2 })
  let started = false
  void noPress(new AbortController().signal).then(() => (started = true))
  await Bun.sleep(1)
  expect(heldOpening().active).toBe(true)
  expect(started).toBe(false)
  send("pointerup")
  expect(heldOpening().active).toBe(true)
  await Bun.sleep(1)
  expect(heldOpening().active).toBe(false)
  expect(started).toBe(true)
})

for (const [type, over] of [
  ["pointercancel", {}],
  ["blur", {}],
  ["pointermove", { buttons: 0 }],
] as const)
  test(`${type} without a release ends the hold`, () => {
    press()
    send(type, over)
    expect(heldOpening().active).toBe(false)
  })

const pressAndBubble = (link: DrawLink) => {
  const event = Object.assign(new Event("pointerdown"), pointer)
  Object.defineProperty(event, "target", { value: link })
  holdOpening(event as PointerEvent)
  window.dispatchEvent(event)
}

test("restoring Profile from history dismisses an opening screen without a pointer release", async () => {
  pressAndBubble(new DrawLink())
  const resumed = noPress(new AbortController().signal)
  send("pageshow", { persisted: false })
  expect(heldOpening().active).toBe(true)

  send("pageshow", { persisted: true })
  expect(heldOpening().active).toBe(false)
  await resumed
})

test("a new primary press ends a hold whose release did not arrive", () => {
  pressAndBubble(new DrawLink())
  expect(heldOpening().active).toBe(true)
  send("pointerdown", { isPrimary: false })
  expect(heldOpening().active).toBe(true)
  send("pointerdown")
  expect(heldOpening().active).toBe(false)
})

test("pressing the same link again starts a fresh hold", async () => {
  const link = new DrawLink()
  pressAndBubble(link)
  expect(heldOpening().active).toBe(true)
  pressAndBubble(link)
  expect(heldOpening().active).toBe(true)
  send("pointerup")
  await Bun.sleep(1)
  expect(heldOpening().active).toBe(false)
})

const pendingWallet = { ...alice, address: null }
const otherWallet = { ...alice, address: "B" }
const checkSession = (
  before: DrawAccount | null,
  updates: (DrawAccount | null)[],
  active: boolean,
) => {
  openingAccount(before)
  press()
  const { revision } = heldOpening()
  for (const account of updates) openingAccount(account)
  expect(heldOpening()).toEqual({ active, revision: active ? revision : revision + 1 })
  send("blur")
}

test("Profile keeps the current sign-in", () => {
  checkSession(alice, [alice], true)
  checkSession(pendingWallet, [alice], true)
})

test("Profile handles sign-in changes", () => {
  checkSession(alice, [pendingWallet, alice], false)
  checkSession(alice, [otherWallet], false)
  checkSession(alice, [pendingWallet, otherWallet], false)
  checkSession(alice, [{ user: "bob", address: "B" }], false)
  checkSession(alice, [{ user: "bob", address: null }], false)
  checkSession(alice, [null], false)
  checkSession(alice, [null, alice], false)
  checkSession(null, [alice], false)
})
