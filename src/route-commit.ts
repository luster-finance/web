import { runRouteTransition } from "./route-motion"
import { asPagePath } from "./routes"

export function siteRouteTransition(source: string, destination: string) {
  const from = new URL(source, location.href)
  const to = new URL(destination, location.href)
  if (
    !document.startViewTransition ||
    matchMedia("(prefers-reduced-motion: reduce)").matches ||
    from.origin !== to.origin ||
    from.pathname === to.pathname ||
    !asPagePath(from.pathname) ||
    !asPagePath(to.pathname)
  )
    return null
  return (commit: () => void | Promise<void>) => runRouteTransition(from, to, commit)
}
