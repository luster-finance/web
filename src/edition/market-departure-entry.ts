import { whenDocumentResumes } from "../document-resume"

type MarketCatalogElement = HTMLElement & { stopCardPress?: () => void }

// The parser starts this before it inserts the first card. A client-side Market
// commit takes ownership of the same listeners before loading the grid module.
function watchCardPress(catalog: MarketCatalogElement, onResume: typeof whenDocumentResumes) {
  if (catalog.stopCardPress) return catalog.stopCardPress
  const lifetime = new AbortController()
  const { signal } = lifetime
  let pending: HTMLAnchorElement | null = null
  let activation: MouseEvent | null = null
  let contextMenu = false
  const clear = () => {
    window.removeEventListener("beforeunload", beforeUnload)
    activation = null
    pending?.removeAttribute("data-opening")
    pending = null
  }
  const beforeUnload = () => {
    // A router-handled click can fall back to a document request after an RSC
    // failure. WebKit sometimes keeps this Market without firing pagehide.
    // For a native click, the document request is the intended first navigation.
    if (activation?.defaultPrevented) clear()
    else if (navigator.vendor === "Apple Computer, Inc.") {
      const click = activation
      // WebKit supplies neither pagehide nor navigateerror for a failed native
      // navigation. Probe after beforeunload, when its loader has been suspended.
      window.setTimeout(() => onResume(() => activation === click && !signal.aborted, clear))
    }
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
  for (const event of ["pagehide", "pageshow", "popstate", "error", "unhandledrejection"])
    window.addEventListener(event, clear, { signal })
  window.navigation?.addEventListener("navigateerror", clear, { signal })
  catalog.stopCardPress = () => {
    clear()
    lifetime.abort()
    delete catalog.stopCardPress
  }
  return catalog.stopCardPress
}

export const marketDepartureScript = `(${watchCardPress.toString()})(document.currentScript.parentElement,${whenDocumentResumes.toString()});`

export function bindMarketDeparture(signal: AbortSignal) {
  const catalog = document.querySelector<MarketCatalogElement>(".market-catalog")
  if (catalog)
    signal.addEventListener("abort", watchCardPress(catalog, whenDocumentResumes), { once: true })
}
