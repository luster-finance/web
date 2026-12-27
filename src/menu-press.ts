import { useSyncExternalStore } from "react"

import type { DrawAccount } from "./edition/draw-intent"
import { asPagePath, pages } from "./routes"

export type MenuPath = keyof typeof pages

// The page pressed in the main navigation. It counts as the current page before the router commits it.
let pressed: MenuPath | null = null
const listeners = new Set<() => void>()
const notify = () => {
  for (const listener of listeners) listener()
}

export function pressMenu(next: MenuPath | null) {
  if (pressed === next) return
  pressed = next
  notify()
}
export const pressedMenu = () => pressed
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
export const usePressedMenu = () => useSyncExternalStore(subscribe, pressedMenu, () => null)

// The opening screen whose Draw now is held down. A browser makes a click only of a press and a release on elements
// that are still in the document, so Profile's opening screen stays in front of its page until the release.
type HeldOpening = { active: boolean; revision: number }
const noneHeld: HeldOpening = { active: false, revision: 0 }
let held = noneHeld
let hold: AbortController | undefined
export const heldOpening = () => held
export const useHeldOpening = () => useSyncExternalStore(subscribe, heldOpening, () => noneHeld)

function endHold(remount = false) {
  if (!hold) return
  hold.abort()
  hold = undefined
  held = { active: false, revision: held.revision + Number(remount) }
  notify()
}

export function holdOpening(event: PointerEvent) {
  if (
    !event.isPrimary ||
    event.button ||
    !(event.target instanceof Element) ||
    !event.target.closest("a[data-free-draw]")
  )
    return
  hold?.abort()
  const life = new AbortController()
  hold = life
  held = { active: true, revision: held.revision }
  const { pointerId } = event
  const end = () => {
    if (hold === life) endHold()
  }
  const options = { capture: true, signal: life.signal }
  // A press on the link can start a new hold before it bubbles to the window.
  window.addEventListener(
    "pointerdown",
    (next) => {
      if (next !== event && next.isPrimary) end()
    },
    { signal: life.signal },
  )
  window.addEventListener(
    "pointerup",
    (event) => {
      // Let the browser dispatch its click before removing the link.
      if (event.pointerId === pointerId) setTimeout(end)
    },
    options,
  )
  window.addEventListener(
    "pointercancel",
    (event) => {
      if (event.pointerId === pointerId) end()
    },
    options,
  )
  // The window can lose focus without receiving the release. Ignore blur on elements within it.
  window.addEventListener("blur", end, { signal: life.signal })
  // WebKit can end a link drag without a pointerup or pointercancel.
  window.addEventListener("dragend", end, options)
  window.addEventListener(
    "pointermove",
    (event) => {
      if (event.pointerId === pointerId && !(event.buttons & 1)) end()
    },
    options,
  )
  notify()
}

let account: DrawAccount | null | undefined

/** Cancels a held press on a sign-in change. */
export function openingAccount(next: DrawAccount | null | undefined) {
  if (next === undefined) return
  const before = account
  account = next
  if (before === undefined) return
  // A new key removes the pressed link even if Profile itself is still on the way.
  if (before?.user !== next?.user || (before?.address && before.address !== next?.address))
    endHold(true)
}

const settled = () => pressed === null && !held.active

/** Resolves when no press is pending. A page module that arrives while another page is on its way waits here,
 * so it never binds to that page's opening screen; the commit aborts `signal` and it never runs. The module of the
 * page behind a held opening screen waits too. */
export function noPress(signal: AbortSignal) {
  if (settled()) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const stop = subscribe(() => {
      if (!settled()) return
      stop()
      resolve()
    })
    signal.addEventListener("abort", stop, { once: true })
  })
}

/** Resolves once no press is pending or `signal` aborts, for a caller that has to end with its page. */
export function pressEnded(signal: AbortSignal) {
  if (signal.aborted) return Promise.resolve()
  return Promise.race([
    noPress(signal),
    new Promise<void>((resolve) =>
      signal.addEventListener("abort", () => resolve(), { once: true }),
    ),
  ])
}

export function menuPathOf(link: HTMLAnchorElement): MenuPath | null {
  const path = link.closest("#main-navigation") && asPagePath(new URL(link.href).pathname)
  return path && path in pages ? (path as MenuPath) : null
}
