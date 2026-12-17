import { useSyncExternalStore } from "react"

import { asPagePath, pages } from "./routes"

export type MenuPath = keyof typeof pages

// The page pressed in the main navigation. It counts as the current page before the router commits it.
let pressed: MenuPath | null = null
let opening: MenuPath | null = null
const listeners = new Set<() => void>()

export function pressMenu(next: MenuPath | null, showOpening = true) {
  const body = showOpening ? next : null
  if (pressed === next && opening === body) return
  opening = body
  pressed = next
  for (const listener of listeners) listener()
}
export const pressedMenu = () => pressed
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
export const useOpeningMenu = () =>
  useSyncExternalStore(
    subscribe,
    () => opening,
    () => null,
  )
export const usePressedMenu = () => useSyncExternalStore(subscribe, pressedMenu, () => null)

/** Resolves when no press is pending. A page module that arrives while another page is on its way waits here,
 * so it never binds to that page's opening screen; the commit aborts `signal` and it never runs. */
export function noPress(signal: AbortSignal) {
  if (pressed === null) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const stop = subscribe(() => {
      if (pressed !== null) return
      stop()
      resolve()
    })
    signal.addEventListener("abort", stop, { once: true })
  })
}

export function menuPathOf(link: HTMLAnchorElement): MenuPath | null {
  const path = link.closest("#main-navigation") && asPagePath(new URL(link.href).pathname)
  return path && path in pages ? (path as MenuPath) : null
}
