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
    phase: "outgoing" | "returning" | "incoming" | "restored",
  ) {
    const source = new URL(from)
    const destination = new URL(to)
    if (
      phase === "returning" ||
      matchMedia("(prefers-reduced-motion: reduce)").matches ||
      skip(source, destination)
    ) {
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
  let backLink = false
  window.addEventListener("click", (e) => {
    backLink = e.target instanceof Element && e.target.closest(".back-link") !== null
  })
  window.addEventListener("pageswap", (e) => {
    const { activation, viewTransition } = e
    const to = activation?.entry?.url
    if (!viewTransition || !to) return
    // Only this document knows whether Market was reached by Back or the body link, or by a menu press, which keeps
    // its cross-fade.
    const returning =
      /^\/coins\/\d{1,3}$/.test(location.pathname) &&
      new URL(to).pathname === "/market" &&
      (backLink || activation.navigationType === "traverse")
    prepare(viewTransition, location.href, to, returning ? "returning" : "outgoing")
  })
  let cached = false
  window.addEventListener("pagehide", (e) => {
    cached = e.persisted
  })
  window.addEventListener("pagereveal", (e) => {
    const phase = cached ? "restored" : "incoming"
    cached = false
    const activation = window.navigation?.activation
    const from = activation?.from?.url
    if (!e.viewTransition || !from) return
    const source = new URL(from)
    if (
      phase === "incoming" &&
      activation?.navigationType === "push" &&
      source.pathname === "/market" &&
      /^\/coins\/\d{1,3}$/.test(location.pathname) &&
      !skip(source, new URL(location.href))
    ) {
      // A captured body cannot receive pointer input. Fade the incoming live content instead.
      void e.viewTransition.ready.catch(() => {})
      e.viewTransition.skipTransition()
      if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
        const enter = () => {
          const content = document.getElementById("content")
          if (content) content.dataset.routeEnter = "coin-native"
          return !!content
        }
        if (!enter()) {
          const observer = new MutationObserver(() => {
            if (enter()) observer.disconnect()
          })
          observer.observe(document.documentElement, { childList: true, subtree: true })
        }
      }
      return
    }
    prepare(e.viewTransition, from, location.href, phase)
  })
}

// Register in the document head so pagereveal is covered even when the body streams later.
export const documentMotionScript = `(${installDocumentMotion.toString()})(${skipIfIneligible.toString()});`

/** How a page arrives inside the document. Only the new body moves; the old one leaves at once. */
export type RouteMotion = "none" | "fade" | "coin-fade" | "menu-fade" | "open" | "back"
export type Travel =
  | { kind: "push" | "menu" }
  | { kind: "traverse"; back: boolean | null; native: boolean }
export type Screen = { narrow: boolean; reduced: boolean; viewTransitions: boolean }

const isCoin = (url: URL) => url.pathname.startsWith("/coins/")
const isList = (url: URL) => url.pathname === "/" || url.pathname === "/market"

// A coin's return to Market, by history or its body link, shows the list at once. A new Market coin stays interactive
// during its live fade. On phones Gacha opens and the other list/coin history slide in the direction of travel. Menu
// and desktop soft navigations keep their own fades.
export function chooseRouteMotion(from: URL, to: URL, travel: Travel, screen: Screen): RouteMotion {
  if (screen.reduced || !screen.viewTransitions || skipIfIneligible(from, to)) return "none"
  // iOS already animated its swipe back.
  if (travel.kind === "traverse" && travel.native) return "none"
  if (travel.kind === "menu" || (!isCoin(from) && !isCoin(to))) return "menu-fade"
  if (isCoin(from) && to.pathname === "/market") return "none"
  const detail = isCoin(from) !== isCoin(to) && (isList(from) || isList(to))
  if (!detail || !screen.narrow) return "fade"
  if (travel.kind === "push" && from.pathname === "/market" && isCoin(to)) return "coin-fade"
  const opens = travel.kind === "traverse" && travel.back !== null ? !travel.back : isCoin(to)
  return opens ? "open" : "back"
}

/** Whether a coin's body link leads to Market. The router keeps the scroll position while the new page's top is in
 * view, so a coin scrolled a little would leave Market scrolled too. */
export const landsOnMarketTop = (from: URL, to: URL, travel: Travel) =>
  travel.kind === "push" && isCoin(from) && to.pathname === "/market"

let active: ViewTransition | undefined
let latest = 0
let planned: { path: string; motion: RouteMotion; top: boolean } | null = null

export const currentScreen = (): Screen => ({
  narrow: matchMedia("(max-width: 639px)").matches,
  reduced: matchMedia("(prefers-reduced-motion: reduce)").matches,
  viewTransitions: !!document.startViewTransition,
})

// Two names for the same fade: switching the name restarts it without laying the page out. The name alternates
// here, not by reading the attribute, so a stop and a start in one task still change it.
let fadeName: "a" | "b" = "b"
// The active CSS fade, cleared by its own completion or cancellation event.
let fading: string | null = null
const watched = new WeakSet<HTMLElement>()
function fade(content: HTMLElement, motion: "fade" | "coin-fade" | "menu-fade") {
  if (!watched.has(content)) {
    watched.add(content)
    const settle = (event: AnimationEvent) => {
      if (event.target === content && event.animationName === fading) fading = null
    }
    content.addEventListener("animationend", settle)
    content.addEventListener("animationcancel", settle)
  }
  fadeName = fadeName === "a" ? "b" : "a"
  const prefix = { fade: "", "menu-fade": "menu-", "coin-fade": "coin-" }[motion]
  const name = prefix + fadeName
  content.dataset.routeEnter = name
  fading = "route-enter-" + name
}

let settledPrefetch: (href: string) => boolean = () => false
/** The router reports whether the payload for a page has arrived and is still fresh. */
export function registerSettledPrefetch(probe: (href: string) => boolean) {
  settledPrefetch = probe
}

/** A press on a menu page whose payload has arrived: the page follows its opening screen within a frame or two,
 * so the fade starts with the press and the page swaps in under it. A press that has to wait shows its opening
 * screen at full strength. */
export function fadeMenuPress(from: URL, to: URL) {
  const content = document.getElementById("content")
  if (
    content &&
    !interrupted &&
    chooseRouteMotion(from, to, { kind: "menu" }, currentScreen()) === "menu-fade" &&
    settledPrefetch(to.href)
  )
    fade(content, "menu-fade")
}

// Whether the latest action cut a motion short. Its page then shows at once, with no motion of its own. So does
// every action that follows a still one within the longest motion (200 ms): a burst of presses stays still to its
// end, and the next action on its own moves as usual.
let interrupted = false
let stillAt = -Infinity

/** Cuts the running motion short, so the next page shows at once. */
export function stopRouteMotion() {
  const now = performance.now()
  const content = document.getElementById("content")
  const nativeCoin = content?.dataset.routeEnter === "coin-native"
  let cutsFade =
    fading !== null ||
    (nativeCoin && content.getAnimations().some((a) => a.playState === "running"))
  // Only the first 120 ms of a menu entrance count as a rapid repeat.
  if (fading?.startsWith("route-enter-menu-")) {
    const animation = content
      ?.getAnimations()
      .find((item) => (item as CSSAnimation).animationName === fading)
    if (typeof animation?.currentTime === "number") cutsFade = animation.currentTime < 120
  }
  interrupted = !!active || cutsFade || now - stillAt < 200
  if (interrupted) stillAt = now
  if (fading || nativeCoin) content?.removeAttribute("data-route-enter")
  fading = null
  active?.skipTransition()
}

/** Whether the latest action cut a motion short. It holds until the next action, however often the router plans
 * that action's page (a Back whose snapshot cannot be restored is planned twice). */
export const cutShort = () => interrupted

/** Records the motion for the page the router is about to commit at `path`, and whether it starts at its top. */
export function planRouteMotion(path: string, motion: RouteMotion, top: boolean) {
  planned = { path, motion, top }
}

/** Called in the layout effect of a page the router committed at `path`. */
export function routeArrived(path: string | null, content: HTMLElement | null) {
  const plan = planned
  planned = null
  if (plan?.path !== path) return
  // In the commit itself, so neither the coin nor Market is painted at the other's position.
  if (plan.top) scrollTo(0, 0)
  if (
    content &&
    (plan.motion === "fade" || plan.motion === "coin-fade" || plan.motion === "menu-fade")
  )
    fade(content, plan.motion)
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
