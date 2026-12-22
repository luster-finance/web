import { pressedMenu } from "./menu-press"
import {
  chooseRouteMotion,
  currentScreen,
  planRouteMotion,
  stopRouteMotion,
  cutShort,
  landsOnMarketTop,
  type Travel,
} from "./route-motion"
import { asPagePath } from "./routes"

export { registerSettledPrefetch } from "./route-motion"

export function sameRouteLocale(source: string, destination: string) {
  const language = (href: string) => new URL(href, location.href).searchParams.get("lang")
  return language(source) === language(destination)
}

// The latest Back or Forward. Registered before the router's own popstate listener, which commits the page.
let nativeTraversal = false
window.addEventListener("popstate", (event) => {
  stopRouteMotion()
  nativeTraversal = event.hasUAVisualTransition === true
})

// The router commits the page, focus and history scroll in its normal order.
// The new page may start a live fade in its layout effect.
export function siteRouteTransition(source: string, destination: string, traversal = false) {
  const from = new URL(source, location.href)
  const to = new URL(destination, location.href)
  const path = asPagePath(to.pathname)
  // Only the page the menu press asked for; another link pressed meanwhile moves as itself.
  const menu = path !== null && pressedMenu() === path
  const travel: Travel = traversal
    ? { kind: "traverse", native: nativeTraversal }
    : { kind: menu ? "menu" : "push" }
  const quiet = cutShort()
  const motion =
    quiet || travel.kind === "menu" ? "none" : chooseRouteMotion(from, to, travel, currentScreen())
  planRouteMotion(path ?? to.pathname, motion, landsOnMarketTop(from, to, travel))
}
