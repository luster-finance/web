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

let active: ViewTransition | undefined
let latest = 0

// Call after the router has resolved data. The callback commits DOM, focus and scroll together.
export async function runRouteTransition(
  from: URL,
  to: URL,
  commit: () => void | Promise<void>,
): Promise<void> {
  const attempt = ++latest
  if (
    active ||
    !document.startViewTransition ||
    matchMedia("(prefers-reduced-motion: reduce)").matches ||
    skipIfIneligible(from, to)
  ) {
    active?.skipTransition()
    await commit()
    return
  }
  const transition = document.startViewTransition(async () => {
    if (attempt === latest) await commit()
  })
  active = transition
  void transition.ready.catch(() => {})
  const settle = () => {
    if (active === transition) active = undefined
  }
  void transition.finished.then(settle, settle)
  await transition.updateCallbackDone
}
