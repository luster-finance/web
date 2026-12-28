import { useSyncExternalStore } from "react"

import { restoreSheetFocus } from "./edition/sheet"

type Press = MouseEvent | KeyboardEvent
type MenuView = "combined" | "account" | "site"
type Opened = { view: MenuView; opener: HTMLElement; byKey: boolean; returnTo?: HTMLElement }

export const desktopMenuQuery = "(min-width: 768px)"
export function headerMenuView(opener: HTMLElement): MenuView {
  if (!matchMedia(desktopMenuQuery).matches) return "combined"
  return opener.matches(".account-trigger") ? "account" : "site"
}

// One panel can be open at a time. It shows the account, site, or both.
let opened: Opened | null = null
const listeners = new Set<() => void>()

function set(next: Opened | null) {
  if (opened === next) return
  opened = next
  for (const listener of listeners) listener()
}
export function onSiteMenu(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
export const openedSiteMenu = () => opened
export const useSiteMenu = () => useSyncExternalStore(onSiteMenu, openedSiteMenu, () => null)

export function openSiteMenu(opener: HTMLElement, event?: Press, returnTo?: HTMLElement) {
  set({
    view: headerMenuView(opener),
    opener,
    byKey: !(event instanceof MouseEvent && event.detail > 0),
    returnTo,
  })
}

/** Closes the menu and gives the focus back to what opened it, or to the control that was pressed to close it. */
export function closeSiteMenu(event?: Press, pressed?: HTMLElement) {
  if (!opened) return
  const opener = pressed ?? opened.opener
  // Signing in or out replaces the account's button.
  restoreSheetFocus(
    opener.isConnected
      ? opener
      : document.querySelector<HTMLElement>(".account > button, .menu-trigger"),
    event,
  )
  set(null)
}

/** Closes the menu for something that takes the focus itself. */
export const leaveSiteMenu = () => set(null)

/** The rows that keys can reach. The languages count only while they are open. */
export const menuRows = (panel: HTMLElement) =>
  Array.from(panel.querySelectorAll<HTMLElement>('[role="menuitem"]')).filter(
    (row) => !row.closest("[hidden], .menu-languages[inert]"),
  )

/** Focuses a row without moving the page. Only the panel scrolls, when a low screen cuts it short. */
export function focusMenuRow(panel: HTMLElement, row: HTMLElement | undefined, ring = true) {
  if (!row) return
  // WebKit draws a ring on script focus unless the last focus came from a click.
  const options = ring ? { preventScroll: true } : { preventScroll: true, focusVisible: false }
  row.focus(options)
  const start = panel.getBoundingClientRect().top
  const end = start + panel.clientHeight
  const { top, bottom } = (row.closest(".menu-row") ?? row).getBoundingClientRect()
  const by = top < start ? top - start : bottom > end ? bottom - end : 0
  // While the panel slides in this comes out as 48.999996, which WebKit cuts to 48, hiding 1px of the row.
  if (by) panel.scrollTop = Math.round(panel.scrollTop + by)
}
