export const routeMotionCSS = "@view-transition { navigation: auto }"

function coinForRoute(from: URL, to: URL) {
  const coin = (path: string) => /^\/coins\/(\d{1,3})$/.exec(path)?.[1]
  if (from.pathname === "/market") return Number(coin(to.pathname)) || null
  if (to.pathname === "/market") return Number(coin(from.pathname)) || null
  return null
}

function nameCoin(serial: number | null) {
  if (!serial || matchMedia("(prefers-reduced-motion: reduce)").matches) return
  const images = [
    ...document.querySelectorAll<HTMLImageElement>(`img[data-transition-coin="${serial}"]`),
  ].filter((image) => {
    if (!image.complete || !image.naturalWidth || !image.checkVisibility({ opacityProperty: true }))
      return false
    const { top, bottom } = image.getBoundingClientRect()
    return bottom > 64 && top < innerHeight
  })
  if (images.length !== 1) return
  const image = images[0]!
  image.style.viewTransitionName = `coin-${serial}`
  return () => {
    image.style.viewTransitionName = ""
  }
}

function skipIfIneligible(from: URL, to: URL) {
  const eligible = (url: URL) =>
    /^\/(?:market|profile|coins\/\d{1,3})?$/.test(url.pathname) &&
    !url.searchParams.has("review") &&
    !url.searchParams.has("preview")
  return (
    from.origin !== to.origin || from.pathname === to.pathname || !eligible(from) || !eligible(to)
  )
}

function installDocumentMotion(
  skip: typeof skipIfIneligible,
  coin: typeof coinForRoute,
  name: typeof nameCoin,
) {
  function prepare(transition: ViewTransition, from: string, to: string) {
    const source = new URL(from)
    const destination = new URL(to)
    if (skip(source, destination)) {
      void transition.ready.catch(() => {})
      transition.skipTransition()
      return
    }
    const clear = name(coin(source, destination))
    if (clear) void transition.finished.then(clear, clear)
  }
  window.addEventListener("pageswap", (e) => {
    const to = e.activation?.entry?.url
    if (e.viewTransition && to) prepare(e.viewTransition, location.href, to)
  })
  window.addEventListener("pagereveal", (e) => {
    const from = window.navigation?.activation?.from?.url
    if (!e.viewTransition || !from) return
    const timing = performance.getEntriesByType("navigation")[0]
    if (timing instanceof PerformanceNavigationTiming && timing.responseStart > 700) {
      void e.viewTransition.ready.catch(() => {})
      e.viewTransition.skipTransition()
      return
    }
    prepare(e.viewTransition, from, location.href)
  })
}

// The destination must register pagereveal before its first paint, before hydration.
export const documentMotionScript = `(${installDocumentMotion.toString()})(${skipIfIneligible.toString()},${coinForRoute.toString()},${nameCoin.toString()});`

let active: ViewTransition | undefined
let latest = 0

// Call after the router has resolved data. The callback commits DOM, focus and scroll together.
export async function runRouteTransition(
  from: URL,
  to: URL,
  commit: () => void | Promise<void>,
): Promise<void> {
  const attempt = ++latest
  if (active || !document.startViewTransition || skipIfIneligible(from, to)) {
    active?.skipTransition()
    await commit()
    return
  }
  const serial = coinForRoute(from, to)
  const clearOld = nameCoin(serial)
  let clearNew: (() => void) | undefined
  const transition = document.startViewTransition(async () => {
    clearOld?.()
    if (attempt !== latest) return
    await commit()
    if (attempt === latest) clearNew = nameCoin(serial)
  })
  active = transition
  void transition.ready.catch(() => {})
  const settle = () => {
    clearNew?.()
    if (active === transition) active = undefined
  }
  void transition.finished.then(settle, settle)
  await transition.updateCallbackDone
}
