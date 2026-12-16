import { pressedMenu } from "./menu-press"
import { runRouteTransition } from "./route-motion"
import { asPagePath } from "./routes"

export function sameRouteLocale(source: string, destination: string) {
  const language = (href: string) => new URL(href, location.href).searchParams.get("lang")
  return language(source) === language(destination)
}

export function siteRouteTransition(source: string, destination: string) {
  const from = new URL(source, location.href)
  const to = new URL(destination, location.href)
  const coin = (url: URL) => url.pathname.startsWith("/coins/")
  // Capturing the page holds the first frame back, so only a coin and its list use a transition.
  if (
    pressedMenu() ||
    coin(from) === coin(to) ||
    from.pathname === "/profile" ||
    to.pathname === "/profile" ||
    !document.startViewTransition ||
    matchMedia("(prefers-reduced-motion: reduce)").matches ||
    from.origin !== to.origin ||
    !asPagePath(from.pathname) ||
    !asPagePath(to.pathname)
  )
    return null
  return (commit: () => void | Promise<void>) => runRouteTransition(from, to, commit)
}
