import { whenDocumentResumes, whenDocumentStays } from "./document-resume"

// Until the router has started, a press on the menu is the browser's own navigation. This marks the pressed link until
// the next page arrives. `aria-current` stays: this page is still the current one. Once the menu says it is routed,
// `menu-press.ts` moves the selection itself, and this only drops a mark left from before.
function watchEarlyMenuPress(
  stays: typeof whenDocumentStays,
  resumes: typeof whenDocumentResumes,
  routed: string,
) {
  const webkit = navigator.vendor === "Apple Computer, Inc."
  let marked: HTMLAnchorElement | null = null
  let timer = 0
  let frame = 0
  // Counts the marks and their ends, so that a look at an earlier press stops.
  let press = 0
  // The press this script makes itself, once the mark is on screen.
  let repeating = false
  // Whether an earlier press may already have the browser on its way to another page.
  let leaving = false
  const clear = () => {
    press++
    clearTimeout(timer)
    cancelAnimationFrame(frame)
    marked?.removeAttribute("data-opening")
    marked = null
  }
  const clearOnceStaying = () => {
    const mine = press
    setTimeout(() =>
      stays(
        () => press === mine,
        () => {
          leaving = false
          clear()
        },
        resumes,
      ),
    )
  }
  // WebKit draws no frame from the start of a navigation until the next page. So the press waits for the frame that
  // shows the mark. Pressing the link again, instead of setting the location, leaves the rest to the browser or, if it
  // has started by now, to the router.
  const pressAfterFrame = (link: HTMLAnchorElement) => {
    frame = requestAnimationFrame(() => {
      timer = window.setTimeout(() => {
        repeating = true
        link.click()
        repeating = false
        clearOnceStaying()
      })
    })
  }
  // React stops a click at document while it is still hydrating the link, so this has to come before React.
  window.addEventListener(
    "click",
    (event) => {
      if (
        event.button ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        !(event.target instanceof Element)
      )
        return
      const link = event.target.closest<HTMLAnchorElement>("a[href]")
      if (!link || link.target || link.hasAttribute("download")) return
      const waits = !leaving
      leaving = true
      if (link.relList.contains("external")) return
      const menu = link.closest("#main-navigation")
      const early = menu && !menu.hasAttribute(routed)
      if (repeating && early) return
      clear()
      if (
        !early ||
        link.origin !== location.origin ||
        (link.pathname === location.pathname && link.search === location.search)
      )
        return
      marked = link
      link.setAttribute("data-opening", "")
      if (webkit && waits) {
        leaving = false
        event.preventDefault()
        event.stopImmediatePropagation()
        pressAfterFrame(link)
      }
      // No frame comes while the browser is leaving, so this press goes on at once.
      else if (webkit) clearOnceStaying()
      // Chromium reports neither an empty response nor a stop after the start-up has replaced the history entry.
      else timer = window.setTimeout(clear, 30_000)
    },
    { capture: true },
  )
  for (const event of ["pagehide", "popstate"])
    window.addEventListener(event, () => {
      leaving = false
      clear()
    })
  if (webkit) return
  // Replacing the history entry during the start-up reports the pending page as aborted, although it keeps loading. The
  // replacement announces itself in the same task. A stopped load announces nothing more.
  let aborted = false
  window.navigation?.addEventListener("navigateerror", () => {
    aborted = true
    setTimeout(() => {
      if (aborted) clear()
      aborted = false
    })
  })
  window.navigation?.addEventListener("navigate", () => {
    aborted = false
  })
}

const routed = "data-routed"

// Runs in <head>, so it is ready before the menu is.
export const menuPressScript = `(${watchEarlyMenuPress.toString()})(${whenDocumentStays.toString()},${whenDocumentResumes.toString()},${JSON.stringify(routed)});`

/** From now on the router handles presses on the menu. Returns how to give them back. */
export function routeMenuPresses() {
  const menu = document.getElementById("main-navigation")
  menu?.setAttribute(routed, "")
  return () => menu?.removeAttribute(routed)
}
