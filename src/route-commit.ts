import { pressedMenu } from "./menu-press"
import {
  chooseRouteMotion,
  currentScreen,
  planRouteMotion,
  stopRouteMotion,
  runRouteTransition,
  cutShort,
  type Travel,
} from "./route-motion"
import { asPagePath } from "./routes"

export function sameRouteLocale(source: string, destination: string) {
  const language = (href: string) => new URL(href, location.href).searchParams.get("lang")
  return language(source) === language(destination)
}

// The latest Back or Forward. Registered before the router's own popstate listener, which commits the page.
let traverse: Travel = { kind: "traverse", back: null, native: false }
let entry = window.navigation?.currentEntry?.index
window.navigation?.addEventListener("currententrychange", (event) => {
  if (event.navigationType !== "traverse") entry = window.navigation?.currentEntry?.index
})
window.addEventListener("popstate", (event) => {
  // Back or Forward during a motion shows the newest page at once.
  stopRouteMotion()
  const index = window.navigation?.currentEntry?.index
  const back = index === undefined || entry === undefined ? null : index < entry
  traverse = { kind: "traverse", back, native: event.hasUAVisualTransition === true }
  entry = index
})

// Plans how the page at `destination` arrives. A slide on a phone returns the View Transition that wraps the
// commit; a fade runs in the new page's layout effect, after the router has committed it as before. A menu press
// started its own fade, or none, when it was pressed. A page whose action cut a motion short arrives still.
export function siteRouteTransition(source: string, destination: string, traversal = false) {
  const from = new URL(source, location.href)
  const to = new URL(destination, location.href)
  const path = asPagePath(to.pathname)
  // Only the page the menu press asked for; another link pressed meanwhile moves as itself.
  const menu = path !== null && pressedMenu() === path
  const travel: Travel = traversal ? traverse : { kind: menu ? "menu" : "push" }
  const quiet = cutShort()
  const motion =
    quiet || travel.kind === "menu" ? "none" : chooseRouteMotion(from, to, travel, currentScreen())
  const sourceList = pressedMenu() ?? from.pathname
  const coinOrigin =
    !traversal && path?.startsWith("/coins/") && (sourceList === "/" || sourceList === "/market")
      ? sourceList
      : undefined
  planRouteMotion(path ?? to.pathname, motion, coinOrigin)
  if (motion !== "open" && motion !== "back") return null
  return (commit: () => void | Promise<void>) => runRouteTransition(motion, commit)
}
