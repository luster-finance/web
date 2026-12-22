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
  // Before hydration a menu link follows the browser's normal document navigation.
  let opening: HTMLAnchorElement | null = null
  let expiry = 0
  const clearPress = () => {
    clearTimeout(expiry)
    opening?.removeAttribute("data-opening")
    opening = null
  }
  // React stops a click at document while it is still hydrating the link, so mark the press before React sees it.
  window.addEventListener(
    "click",
    (event) => {
      clearPress()
      if (
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        !(event.target instanceof Element)
      )
        return
      const link = event.target.closest<HTMLAnchorElement>("#main-navigation a[href]")
      if (
        !link ||
        link.target ||
        link.hasAttribute("download") ||
        link.relList.contains("external") ||
        link.origin !== location.origin ||
        link.href === location.href
      )
        return
      opening = link
      link.setAttribute("data-opening", "")
      // Not every load that ends without a page is reported: an empty response is not, nor is a stop after start-up
      // has replaced the history entry.
      expiry = window.setTimeout(clearPress, 10_000)
    },
    { capture: true },
  )
  // A click the router handles comes back cancelled in the same task, before any frame shows the mark.
  window.addEventListener("click", (event) => {
    if (event.defaultPrevented) clearPress()
  })
  for (const event of ["pagehide", "popstate", "pointerdown", "keydown"])
    window.addEventListener(event, clearPress)
  // Replacing the history entry during start-up reports the pending page as aborted although it keeps loading. The
  // replacement announces itself in the same task; a stopped load announces nothing more.
  let aborted = false
  window.navigation?.addEventListener("navigateerror", () => {
    aborted = true
    setTimeout(() => {
      if (aborted) clearPress()
      aborted = false
    })
  })
  window.navigation?.addEventListener("navigate", () => {
    aborted = false
  })
  window.addEventListener("pagereveal", () => {
    const activation = window.navigation?.activation
    if (
      activation?.navigationType !== "push" ||
      !activation.from?.url ||
      matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return
    const source = new URL(activation.from.url)
    if (
      source.pathname !== "/market" ||
      !/^\/coins\/\d{1,3}$/.test(location.pathname) ||
      skip(source, new URL(location.href))
    )
      return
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
  })
}

// Register in the document head so pagereveal is covered even when the body streams later.
export const documentMotionScript = `(${installDocumentMotion.toString()})(${skipIfIneligible.toString()});`

/** How a page arrives inside the document. Only the new body moves; the old one leaves at once. */
export type RouteMotion = "none" | "fade" | "coin-fade" | "menu-fade"
export type Travel = { kind: "push" | "menu" } | { kind: "traverse"; native: boolean }
export type Screen = { narrow: boolean; reduced: boolean; viewTransitions: boolean }

const isCoin = (url: URL) => url.pathname.startsWith("/coins/")
const isList = (url: URL) => url.pathname === "/" || url.pathname === "/market"

// A coin's return to Market, by history or its body link, shows the list at once.
export function chooseRouteMotion(from: URL, to: URL, travel: Travel, screen: Screen): RouteMotion {
  if (screen.reduced || !screen.viewTransitions || skipIfIneligible(from, to)) return "none"
  // iOS already animated its swipe back.
  if (travel.kind === "traverse" && travel.native) return "none"
  if (travel.kind === "menu" || (!isCoin(from) && !isCoin(to))) return "menu-fade"
  if (isCoin(from) && to.pathname === "/market") return "none"
  const detail = isCoin(from) !== isCoin(to) && (isList(from) || isList(to))
  if (!detail || !screen.narrow) return "fade"
  if (travel.kind === "push" && from.pathname === "/market" && isCoin(to)) return "coin-fade"
  return "none"
}

/** Whether a coin's body link leads to Market. The router keeps the scroll position while the new page's top is in
 * view, so a coin scrolled a little would leave Market scrolled too. */
export const landsOnMarketTop = (from: URL, to: URL, travel: Travel) =>
  travel.kind === "push" && isCoin(from) && to.pathname === "/market"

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
  interrupted = cutsFade || now - stillAt < 200
  if (interrupted) stillAt = now
  if (fading || nativeCoin) content?.removeAttribute("data-route-enter")
  fading = null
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
  if (content && plan.motion !== "none") fade(content, plan.motion)
}
