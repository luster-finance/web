import { whenDocumentResumes } from "../document-resume"

export const marketCardDepartureResumedEvent = "luster-market-card-departure-resumed"

type MarketCatalogElement = HTMLElement & { stopCardPress?: () => void }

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
  navigation?.addEventListener(
    "navigateerror",
    (event) => {
      if (!pending) return
      if (event.error?.name !== "AbortError" || activation?.defaultPrevented) {
        clear()
        return
      }
      // The startup history replacement reports an abort just before announcing the
      // replacement in the same task. The browser can still be loading the detail.
      const revision = pressRevision
      let replaced = false
      const checkReplacement = ({ navigationType, destination }: NavigateEvent) => {
        replaced =
          navigationType === "replace" &&
          destination.sameDocument &&
          destination.url === location.href
      }
      navigation.addEventListener("navigate", checkReplacement, { once: true, signal })
      setTimeout(() => {
        navigation.removeEventListener("navigate", checkReplacement)
        if (pressRevision === revision && !replaced) clear()
      })
    },
    { signal },
  )
  catalog.stopCardPress = () => {
    clear()
    lifetime.abort()
    delete catalog.stopCardPress
  }
  return catalog.stopCardPress
}

export const marketDepartureScript = `(${watchCardPress.toString()})(document.currentScript.parentElement,${whenDocumentResumes.toString()},${JSON.stringify(marketCardDepartureResumedEvent)});`

export function bindMarketDeparture(signal: AbortSignal) {
  const catalog = document.querySelector<MarketCatalogElement>(".market-catalog, .pool")
  if (catalog)
    signal.addEventListener(
      "abort",
      watchCardPress(catalog, whenDocumentResumes, marketCardDepartureResumedEvent),
      { once: true },
    )
}
