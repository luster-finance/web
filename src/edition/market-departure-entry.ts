import { whenDocumentResumes } from "../document-resume"

export const marketCardDepartureResumedEvent = "luster-market-card-departure-resumed"

type CardHistory = {
  entry: NavigationHistoryEntry
  revision: number
  state: unknown
  publish?: () => void
}

type MarketCatalogElement = HTMLElement & {
  stopCardPress?: () => void
  cardHistory?: CardHistory
}

// The parser starts this before it inserts the first card. A client-side grid
// commit takes ownership of the same listeners before loading the grid module.
function watchCardPress(
  catalog: MarketCatalogElement,
  onResume: typeof whenDocumentResumes,
  resumedEvent: string,
) {
  if (catalog.stopCardPress) return catalog.stopCardPress
  const lifetime = new AbortController()
  const { signal } = lifetime
  let pending: HTMLAnchorElement | null = null
  let activation: MouseEvent | null = null
  let contextMenu = false
  let pressRevision = 0
  const clear = () => {
    window.removeEventListener("beforeunload", beforeUnload)
    activation = null
    pending?.removeAttribute("data-opening")
    pending = null
  }
  const beforeUnload = () => {
    const click = activation
    if (!click) return
    if (click.defaultPrevented) clear()
    if (navigator.vendor !== "Apple Computer, Inc.") return

    // WebKit can keep the Market document after a failed or empty response.
    const revision = pressRevision
    window.setTimeout(() =>
      onResume(
        () => pressRevision === revision && !signal.aborted && catalog.isConnected,
        () => {
          clear()
          if (!catalog.hasAttribute("data-departing")) return
          catalog.removeAttribute("data-departing")
          catalog.dispatchEvent(new Event(resumedEvent))
        },
      ),
    )
  }
  const resetGesture = () => {
    contextMenu = false
  }
  catalog.addEventListener(
    "contextmenu",
    () => {
      contextMenu = true
    },
    { signal },
  )
  for (const event of ["pointerdown", "keydown"])
    catalog.addEventListener(event, resetGesture, { signal })
  // The site router handles the same ordinary click on document. Leave link activation,
  // modifier keys and navigation ordering to the browser and router.
  document.body.addEventListener(
    "click",
    (event) => {
      if (
        event.defaultPrevented ||
        event.button ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return
      const link =
        event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null
      if (
        !link ||
        link.target ||
        link.hasAttribute("download") ||
        link.relList.contains("external")
      )
        return
      pressRevision++
      clear()
      if (!contextMenu && catalog.contains(link) && link.matches("a.prize[data-serial]")) {
        catalog.setAttribute("data-departing", "")
        pending = link
        activation = event
        link.setAttribute("data-opening", "")
        window.addEventListener("beforeunload", beforeUnload, { once: true, signal })
      }
    },
    { signal },
  )
  for (const event of ["pagehide", "pageshow", "popstate"])
    window.addEventListener(
      event,
      () => {
        pressRevision++
        clear()
      },
      { signal },
    )
  for (const event of ["error", "unhandledrejection"])
    window.addEventListener(event, clear, { signal })
  const navigation = window.navigation
  const publishHistory = () => {
    const history = catalog.cardHistory
    if (!history) return
    // Publish after the browser finishes canceling the navigation or restoring the document.
    setTimeout(() => {
      if (catalog.cardHistory !== history) return
      delete catalog.cardHistory
      if (navigation.currentEntry === history.entry) history.publish?.()
    })
  }
  navigation?.addEventListener(
    "navigate",
    ({ destination }) => {
      if (
        navigator.vendor === "Apple Computer, Inc." ||
        destination.sameDocument ||
        destination.url !== pending?.href ||
        activation?.defaultPrevented ||
        document.getElementById("main-navigation")?.hasAttribute("data-routed")
      )
        return
      const entry = navigation.currentEntry
      if (!entry) return
      const previous = catalog.cardHistory
      catalog.cardHistory = {
        entry,
        revision: pressRevision,
        state: previous?.entry === entry ? previous.state : window.history.state,
        publish: previous?.entry === entry ? previous.publish : undefined,
      }
    },
    { signal },
  )
  navigation?.addEventListener(
    "navigateerror",
    () => {
      if (!catalog.cardHistory || catalog.cardHistory.revision === pressRevision) clear()
      publishHistory()
    },
    { signal },
  )
  window.addEventListener(
    "pageshow",
    (event) => {
      if (event.persisted) publishHistory()
    },
    { signal },
  )
  catalog.stopCardPress = () => {
    clear()
    lifetime.abort()
    delete catalog.cardHistory
    delete catalog.stopCardPress
  }
  return catalog.stopCardPress
}

export const marketDepartureScript = `(${watchCardPress.toString()})(document.currentScript.parentElement,${whenDocumentResumes.toString()},${JSON.stringify(marketCardDepartureResumedEvent)});`

function cardHistory() {
  const entry = window.navigation?.currentEntry
  if (!entry) return
  const pending =
    document.querySelector<MarketCatalogElement>(".market-catalog, .pool")?.cardHistory
  return pending?.entry === entry ? pending : undefined
}

export function readCardDepartureHistory(): unknown {
  const pending = cardHistory()
  return pending ? pending.state : window.history.state
}

export function replaceCardDepartureHistory(
  state: unknown,
  href: string | URL | null | undefined,
  replace: () => void,
) {
  const pending = cardHistory()
  if (!pending || (href != null && new URL(href, location.href).href !== location.href)) {
    replace()
    return
  }
  // A same-URL history write makes Chromium discard its pending document
  // navigation event. Keep the latest metadata available to the router.
  pending.state = state
  pending.publish = replace
}

export function bindMarketDeparture(signal: AbortSignal) {
  const catalog = document.querySelector<MarketCatalogElement>(".market-catalog, .pool")
  if (catalog)
    signal.addEventListener(
      "abort",
      watchCardPress(catalog, whenDocumentResumes, marketCardDepartureResumedEvent),
      { once: true },
    )
}
