import { whenDocumentResumes } from "./document-resume"
import { discardLinkedDraw } from "./edition/draw-intent"

type PageState = "stays" | "returned" | "unknown"

// How long the page on screen may wait, unusable, for an answer or for its reload.
const patience = 30_000
// Between the two looks that must agree that the page stays. In the records of WebKit, once a page was leaving, every
// image that needed a load failed, from the first look, at most 29 ms after the press, until the next page. This is
// eight times as long. It also delays the error screen of a page that never left.
const betweenLooks = 250
let checking: Promise<PageState> | undefined
let reloading: Promise<void> | undefined

/** Whether this page stays on screen: it never left, or it was leaving and is back. It takes two looks in a row without
 * a failure in between. Components that fail together share one check. A browser that shows no images may never
 * answer. */
function pageState() {
  checking ??= new Promise<PageState>((resolve) => {
    const settled = new AbortController()
    const { signal } = settled
    const settle = (state: PageState) => {
      settled.abort()
      clearTimeout(timer)
      checking = undefined
      resolve(state)
    }
    const timer = setTimeout(() => settle("unknown"), patience)
    const show = (event: PageTransitionEvent) => {
      if (event.persisted) settle("returned")
    }
    window.addEventListener("pageshow", show, { signal })
    let left = false
    const look = (again: boolean) =>
      whenDocumentResumes(
        () => !signal.aborted,
        (wasLeaving) => {
          left ||= wasLeaving
          if (again && !wasLeaving) settle(left ? "returned" : "stays")
          else setTimeout(look, betweenLooks, true)
        },
      )
    look(false)
  })
  return checking
}

/** Reloads the page once for all its components. A page that a reload opened does not reload again, so a component
 * that stays broken cannot repeat it. Returns when there is no reload, or it has not replaced the page in time. */
async function reloadOnce() {
  const [opened] = performance.getEntriesByType("navigation")
  if (!opened || !("type" in opened) || opened.type === "reload") return
  reloading ??= new Promise((resolve) => {
    setTimeout(resolve, patience)
    location.reload()
  })
  await reloading
}

/** Loads a module React waits for. WebKit cancels a page's imports as soon as the page starts to leave, and React would
 * replace the page with an error screen. So a failed import stays pending, and the page the server drew stays on
 * screen, until it is known whether the page is leaving. iOS may send no beforeunload to tell. */
export async function importWhileStaying<T>(load: () => Promise<T>): Promise<T> {
  let cancelled = false
  for (;;) {
    try {
      return await load()
    } catch (error) {
      if (navigator.vendor !== "Apple Computer, Inc.") throw error
      const state = await pageState()
      if (state === "returned") {
        // The visitor pressed something else after the draw link. The module about to load must not go on with the draw.
        discardLinkedDraw()
        cancelled = true
        continue
      }
      // WebKit may keep a cancelled module as failed for the life of the document.
      if (state === "stays" && cancelled) await reloadOnce()
      throw error
    }
  }
}
