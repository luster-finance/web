import { useSyncExternalStore } from "react"

import { asPagePath, pages } from "./routes"

export type MenuPath = keyof typeof pages

// The page pressed in the main navigation. It counts as the current page before the router commits it.
let pressed: MenuPath | null = null
const listeners = new Set<() => void>()

export function pressMenu(next: MenuPath | null) {
  if (pressed === next) return
  pressed = next
  for (const listener of listeners) listener()
}
export const pressedMenu = () => pressed
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
export const usePressedMenu = () => useSyncExternalStore(subscribe, pressedMenu, () => null)

export function menuPathOf(link: HTMLAnchorElement): MenuPath | null {
  const path = link.closest("#main-navigation") && asPagePath(new URL(link.href).pathname)
  return path && path in pages ? (path as MenuPath) : null
}
