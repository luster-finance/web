export const routeMotionCSS = "@view-transition { navigation: auto }"

function skipIfIneligible(from: URL, to: URL) {
  const eligible = (url: URL) =>
    /^\/(?:market|profile|coins\/\d{1,3})?$/.test(url.pathname) &&
    !url.searchParams.has("review") &&
    !url.searchParams.has("preview")
  return (
    from.origin !== to.origin || from.pathname === to.pathname || !eligible(from) || !eligible(to)
  )
}

function installDocumentMotion(skip: typeof skipIfIneligible) {
  function prepare(
    transition: ViewTransition,
    from: string,
    to: string,
    phase: "outgoing" | "incoming" | "restored",
  ) {
    const source = new URL(from)
    const destination = new URL(to)
    if (matchMedia("(prefers-reduced-motion: reduce)").matches || skip(source, destination)) {
      void transition.ready.catch(() => {})
      transition.skipTransition()
      return
    }
    // A cached document retains the navigation timing from its first load.
    const timing = phase === "incoming" && performance.getEntriesByType("navigation")[0]
    if (timing instanceof PerformanceNavigationTiming && timing.responseStart > 700) {
      void transition.ready.catch(() => {})
      transition.skipTransition()
      return
    }
  }
  window.addEventListener("pageswap", (e) => {
    const to = e.activation?.entry?.url
    if (e.viewTransition && to) prepare(e.viewTransition, location.href, to, "outgoing")
  })
  let cached = false
  window.addEventListener("pagehide", (e) => {
    cached = e.persisted
  })
  window.addEventListener("pagereveal", (e) => {
    const phase = cached ? "restored" : "incoming"
    cached = false
    const from = window.navigation?.activation?.from?.url
    if (!e.viewTransition || !from) return
    prepare(e.viewTransition, from, location.href, phase)
  })
}

// Register in the document head so pagereveal is covered even when the body streams later.
export const documentMotionScript = `(${installDocumentMotion.toString()})(${skipIfIneligible.toString()});`

/** How a page arrives inside the document. Only the new body moves; the old one leaves at once. */
type TabMotion = "tab-forward" | "tab-back" | "tab-fade"
export type RouteMotion = "none" | "fade" | "open" | "back" | TabMotion
type CoinOrigin = "/" | "/market"
export type Travel =
  | { kind: "push" }
  | { kind: "menu"; origin?: CoinOrigin }
  | { kind: "traverse"; back: boolean | null; native: boolean }
export type Screen = { narrow: boolean; reduced: boolean; viewTransitions: boolean }

const isCoin = (url: URL) => url.pathname.startsWith("/coins/")
const isList = (url: URL) => url.pathname === "/" || url.pathname === "/market"

const tabOrder = (path: string) => ["/", "/market", "/profile"].indexOf(path)
export function chooseRouteMotion(from: URL, to: URL, travel: Travel, screen: Screen): RouteMotion {
  if (screen.reduced || skipIfIneligible(from, to)) return "none"
  if (travel.kind === "traverse" && travel.native) return "none"
  const source =
    isCoin(from) && travel.kind === "menu" ? (travel.origin ?? "/market") : from.pathname
  const left = tabOrder(source)
  const right = tabOrder(to.pathname)
  if (left >= 0 && right >= 0 && travel.kind !== "push") {
    if (!screen.viewTransitions) return "fade"
    return right > left ? "tab-forward" : right < left ? "tab-back" : "tab-fade"
  }
  if (!screen.viewTransitions) return "none"
  const detail =
    travel.kind !== "menu" && isCoin(from) !== isCoin(to) && (isList(from) || isList(to))
  if (!detail || !screen.narrow) return "fade"
  const opens = travel.kind === "traverse" && travel.back !== null ? !travel.back : isCoin(to)
  return opens ? "open" : "back"
}

let active: ViewTransition | undefined
let latest = 0
let planned: { path: string; motion: RouteMotion; coinOrigin?: CoinOrigin } | null = null

export const currentScreen = (): Screen => ({
  narrow: matchMedia("(max-width: 639px)").matches,
  reduced: matchMedia("(prefers-reduced-motion: reduce)").matches,
  viewTransitions: !!document.startViewTransition,
})

// Two names for the same fade: switching the name restarts it without laying the page out. The name alternates
// here, not by reading the attribute, so a stop and a start in one task still change it.
let fadeName: "a" | "b" = "b"
// The fade on screen, by its animation name, until that animation ends or is cancelled. Kept here so a press never
// asks the page for its animations.
let fading: string | null = null
const watched = new WeakSet<HTMLElement>()
function enter(content: HTMLElement, motion: "fade" | TabMotion) {
  if (!watched.has(content)) {
    watched.add(content)
    const settle = (event: AnimationEvent) => {
      if (event.target === content && event.animationName === fading) fading = null
    }
    content.addEventListener("animationend", settle)
    content.addEventListener("animationcancel", settle)
  }
  fadeName = fadeName === "a" ? "b" : "a"
  content.dataset.routeEntry = motion
  content.dataset.routeEnter = fadeName
  fading = "route-enter-" + fadeName
}

/** Start on the press so the opening screen and the committed page share one animation clock. */
export function enterMenu(from: URL, to: URL) {
  const content = document.getElementById("content")
  if (!content || interrupted) return
  const motion = chooseRouteMotion(
    from,
    to,
    { kind: "menu", origin: history.state?.lusterCoinOrigin },
    currentScreen(),
  )
  if (motion !== "none" && motion !== "open" && motion !== "back") enter(content, motion)
}

// Whether the latest action cut a motion short. Its page then shows at once, with no motion of its own. So does
// every action that follows a still one within the longest motion (200 ms): a burst of presses stays still to its
// end, and the next action on its own moves as usual.
let interrupted = false
let stillAt = -Infinity

/** Cuts the running motion short, so the next page shows at once. */
export function stopRouteMotion() {
  const now = performance.now()
  interrupted = !!active || fading !== null || now - stillAt < 200
  if (interrupted) stillAt = now
  if (fading) document.getElementById("content")?.removeAttribute("data-route-enter")
  fading = null
  active?.skipTransition()
}

/** Whether the latest action cut a motion short. It holds until the next action, however often the router plans
 * that action's page (a Back whose snapshot cannot be restored is planned twice). */
export const cutShort = () => interrupted

/** Records the motion for the page the router is about to commit at `path`. */
export function planRouteMotion(path: string, motion: RouteMotion, coinOrigin?: CoinOrigin) {
  planned = { path, motion, coinOrigin }
}

/** Called in the layout effect of a page the router committed at `path`. */
export function routeArrived(path: string | null, content: HTMLElement | null) {
  const plan = planned
  planned = null
  if (!plan || plan.path !== path) return
  if (plan.coinOrigin)
    history.replaceState({ ...history.state, lusterCoinOrigin: plan.coinOrigin }, "")
  const { motion } = plan
  if (content && motion !== "none" && motion !== "open" && motion !== "back") enter(content, motion)
}

// Call after the router has resolved data. The callback commits DOM, focus and scroll together.
export async function runRouteTransition(
  motion: "open" | "back",
  commit: () => void | Promise<void>,
): Promise<void> {
  const attempt = ++latest
  if (active || !document.startViewTransition) {
    // A move during a slide shows its page at once.
    active?.skipTransition()
    await commit()
    return
  }
  const root = document.documentElement
  root.dataset.routeMotion = motion
  const transition = document.startViewTransition(async () => {
    if (attempt === latest) await commit()
  })
  active = transition
  void transition.ready.catch(() => {})
  const settle = () => {
    if (active !== transition) return
    active = undefined
    delete root.dataset.routeMotion
  }
  void transition.finished.then(settle, settle)
  await transition.updateCallbackDone
}
