// The pack's entry and the page's own entry before it carry the same number. Only a Back leads from the one to the
// other, however many more entries at this address lie beyond them.
const packKey = "lusterPack"
const ownKey = "lusterPage"
const read = (key: string) => (history.state as Record<string, unknown> | null)?.[key]

// A traversal ends in a later task. A second one in between would leave the page.
let leaving: AbortController | undefined
function arrived() {
  leaving?.abort()
  leaving = undefined
}
function leave() {
  if (leaving || !read(packKey)) return
  leaving = new AbortController()
  window.addEventListener("popstate", () => setTimeout(arrived), {
    once: true,
    signal: leaving.signal,
  })
  history.back()
}

export type BackGuard = {
  /** Adds the entry at the press that starts a purchase. Until `hold`, one Back still leaves the page. */
  expect(): void
  /** Keeps the page at the first Back, until `release`. */
  hold(): void
  /**
   * Ends both and takes the entry away, so that the next Back leaves the page as before. Without `step` the entry
   * stays, because a step back would call off a page that is on its way. A Back from it still leaves the page.
   */
  release(step?: boolean): void
  /** Whether the latest Back or Forward only moved between that entry and the page's own. */
  moved(): boolean
}

/**
 * Keeps one Back on the page while a pack is open. No page can stop the swipe from the edge of an iPhone or the back
 * gesture of Android, and in a wallet's browser either comes easily while the pack is torn.
 *
 * Every step of its own goes back, and at most one follows a press. So no order of entries can send the tab to and fro.
 */
export function backGuard(signal: AbortSignal): BackGuard {
  let expected = false
  let scope: AbortController | undefined
  let hidden = false
  let pack = read(packKey)
  let moved = false

  // The browser's own Back skips an entry that a script added too long after a press: WebKit counts 10 seconds, Chromium
  // any press since the page loaded or last went Back or Forward. Approving in the wallet can take longer and is no
  // press on the page, so the press that starts the purchase adds the entry. This check is stricter than both.
  function take() {
    if (leaving || read(packKey) || navigator.userActivation?.isActive === false) return
    // Coming back to the page's own entry must not scroll: the buyer may have moved since. The router scrolls to a
    // position in the state, or without one to the address's hash. The browser scrolls unless it is told not to.
    pack = Date.now()
    const own = { ...history.state, [ownKey]: pack }
    delete own.__vinext_scrollX
    delete own.__vinext_scrollY
    if (location.hash) own.__vinext_scrollY = scrollY
    history.replaceState(own, "")
    history.scrollRestoration = "manual"
    history.pushState({ [packKey]: pack }, "")
    history.scrollRestoration = "auto"
  }

  window.addEventListener(
    "popstate",
    () => {
      const from = pack
      pack = read(packKey)
      moved = !!(from || pack)
      if (!from || read(ownKey) !== from) return
      if (!leaving && !scope) {
        // No pack is open, so this Back was meant for the page.
        history.scrollRestoration = "auto"
        return history.back()
      }
      const stepped = !!leaving
      setTimeout(() => {
        if (read(ownKey) !== from) return
        history.scrollRestoration = "auto"
        // A purchase can start while the entry of the last one goes away.
        if (stepped && !signal.aborted && (expected || scope)) take()
      })
    },
    { signal },
  )
  window.addEventListener("pagehide", () => (hidden = true), { signal })
  window.addEventListener(
    "pageshow",
    (event) => {
      if (!event.persisted) return
      // The page comes back from the browser's cache, maybe before a step back has ended.
      hidden = false
      arrived()
    },
    { signal },
  )

  return {
    expect() {
      expected = true
      take()
    },
    hold() {
      expected = false
      scope?.abort()
      scope = new AbortController()
      take()
      for (const type of ["pointerup", "click", "keydown"])
        window.addEventListener(type, take, { capture: true, signal: scope.signal })
    },
    release(step = true) {
      if (!expected && !scope) return
      expected = false
      scope?.abort()
      scope = undefined
      // While the page is going away, the step back would start from the page that replaces it.
      if (step && !hidden) leave()
    },
    moved: () => moved,
  }
}
