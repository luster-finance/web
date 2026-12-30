import { whenDocumentStays } from "./document-resume"
import { discardLinkedDraw } from "./edition/draw-intent"

type PageState = "stays" | "returned" | "unknown"

// How long the page on screen may wait, unusable, for an answer or for its reload.
const patience = 30_000
let checking: Promise<PageState> | undefined
let reloading: Promise<void> | undefined

/** Whether this page stays on screen: it never left, or it was leaving and is back. Components that fail together share
 * one check. */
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
    whenDocumentStays(
      () => !signal.aborted,
      (left) => settle(left ? "returned" : "stays"),
    )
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
