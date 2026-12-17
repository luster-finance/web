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

export type RouteMotion = "none" | "fade" | "open" | "back" | "menu"
export type Travel =
  | { kind: "push" | "menu" }
  | { kind: "traverse"; back: boolean | null; native: boolean }
export type Screen = { narrow: boolean; reduced: boolean; viewTransitions: boolean }

const isCoin = (url: URL) => url.pathname.startsWith("/coins/")
const isList = (url: URL) => url.pathname === "/" || url.pathname === "/market"

export function chooseRouteMotion(from: URL, to: URL, travel: Travel, screen: Screen): RouteMotion {
  if (screen.reduced || !screen.viewTransitions || skipIfIneligible(from, to)) return "none"
  if (travel.kind === "traverse" && travel.native) return "none"
  if (travel.kind === "menu" || (travel.kind === "traverse" && !isCoin(from) && !isCoin(to)))
    return "menu"
  const detail = isCoin(from) !== isCoin(to) && (isList(from) || isList(to))
  if (!detail || !screen.narrow) return "fade"
  const opens = travel.kind === "traverse" && travel.back !== null ? !travel.back : isCoin(to)
  return opens ? "open" : "back"
}

let active: ViewTransition | undefined
let pendingSnapshot: ViewTransition | undefined
export const waitingForSnapshot = () => pendingSnapshot !== undefined
let latest = 0
let planned: { path: string; motion: RouteMotion } | null = null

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
function enter(content: HTMLElement) {
  if (!watched.has(content)) {
    watched.add(content)
    const settle = (event: AnimationEvent) => {
      if (event.target === content && event.animationName === fading) fading = null
    }
    content.addEventListener("animationend", settle)
    content.addEventListener("animationcancel", settle)
  }
  fadeName = fadeName === "a" ? "b" : "a"
  content.dataset.routeEnter = fadeName
  fading = "route-enter-" + fadeName
}

type Commit = () => void | Promise<void>
let capture: { publish?: () => void; updated: Promise<void> } | undefined

// Start capturing on the press. The router prepares its ordinary commit in parallel.
export function captureMenu(open: () => void) {
  const pending: NonNullable<typeof capture> = { updated: Promise.resolve() }
  capture = pending
  pending.updated = runRouteTransition("menu", () => {
    if (capture !== pending) return
    capture = undefined
    scrollTo(0, 0)
    if (pending.publish) pending.publish()
    else open()
  })
}

// If data is ready during capture, publish it synchronously in the update callback.
// After that boundary the router replaces the opening screen in its normal commit.
export function scheduleMenuCommit() {
  const pending = capture
  if (!pending) return null
  return async (commit: Commit) => {
    let completion = Promise.resolve()
    pending.publish = () => {
      completion = Promise.resolve(commit())
    }
    await pending.updated
    await completion
  }
}

// Whether the latest action cut a motion short. Its page then shows at once, with no motion of its own. So does
// every action that follows a still one within the 200 ms interruption window: a burst of presses stays still to its
// end, and the next action on its own moves as usual.
let interrupted = false
let stillAt = -Infinity

/** Cuts the running motion short, so the next page shows at once. */
export function stopRouteMotion() {
  const now = performance.now()
  interrupted = !!active || fading !== null || now - stillAt < 200
  if (interrupted) stillAt = now
  // An ended detail fade still has its CSS name. Uncovering that rule after
  // WebKit's live menu animation would start the detail fade a second time.
  document.getElementById("content")?.removeAttribute("data-route-enter")
  fading = null
  capture = undefined
  if (active) {
    active.skipTransition()
    delete document.documentElement.dataset.menuIncoming
  }
}

/** Whether the latest action cut a motion short. It holds until the next action, however often the router plans
 * that action's page (a Back whose snapshot cannot be restored is planned twice). */
export const cutShort = () => interrupted

/** Records the motion for the page the router is about to commit at `path`. */
export function planRouteMotion(path: string, motion: RouteMotion) {
  planned = { path, motion }
}

/** Called in the layout effect of a page the router committed at `path`. */
export function routeArrived(path: string | null, content: HTMLElement | null) {
  const plan = planned
  planned = null
  if (!plan || plan.path !== path) return
  if (content && plan.motion === "fade") enter(content)
}

// Menu updates must stay synchronous. Detail transitions keep the router’s commit boundary.
export async function runRouteTransition(
  motion: "open" | "back" | "menu",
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
  let completion = Promise.resolve()
  const transition = document.startViewTransition(() => {
    if (attempt !== latest) return
    if (motion === "menu") {
      if (!interrupted) root.dataset.menuIncoming = ""
      completion = Promise.resolve(commit())
      return
    }
    return commit()
  })
  active = transition
  pendingSnapshot = transition
  const captured = () => {
    if (pendingSnapshot === transition) pendingSnapshot = undefined
  }
  void transition.ready.then(captured, captured)
  const settle = () => {
    if (active !== transition) return
    active = undefined
    delete root.dataset.menuIncoming
    delete root.dataset.routeMotion
  }
  void transition.finished.then(settle, settle)
  await transition.updateCallbackDone
  await completion
}
