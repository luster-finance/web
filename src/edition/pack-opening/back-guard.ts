/** Marks the history entry that Back takes while a pack is open. */
const mark = "lusterPack"
const held = () => !!(history.state as Record<string, unknown> | null)?.[mark]

// A traversal ends in a later task. A second one in between would leave the page.
let leaving: AbortController | undefined
function arrived() {
  leaving?.abort()
  leaving = undefined
}
function leave() {
  if (leaving || !held()) return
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
   * stays until that Back, because a step back would call off a page that is on its way.
   */
  release(step?: boolean): void
  /** Whether the latest Back or Forward only moved between that entry and the page's own. */
  moved(): boolean
}

/**
 * Keeps one Back on the page while a pack is open. No page can stop the swipe from the edge of an iPhone or the back
 * gesture of Android, and in a wallet's browser either comes easily while the pack is torn.
 */
export function backGuard(signal: AbortSignal): BackGuard {
  const page = location.pathname
  let expected = false
  let scope: AbortController | undefined
  let hidden = false
  let before = held()
  let moved = false

  // The browser's own Back skips an entry that a script added too long after a press: WebKit counts 10 seconds, Chromium
  // any press since the page loaded or last went Back or Forward. Approving in the wallet can take longer and is no
  // press on the page, so the press that starts the purchase adds the entry. This check is stricter than both.
  function take() {
    if (leaving || held() || navigator.userActivation?.isActive === false) return
    // Coming back to the page's own entry must not scroll: the buyer may have moved since. The router scrolls to a
    // position in the state, or without one to the address's hash. The browser scrolls unless it is told not to.
    const own = { ...history.state }
    delete own.__vinext_scrollX
    delete own.__vinext_scrollY
    if (location.hash) own.__vinext_scrollY = scrollY
    history.replaceState(own, "")
    history.scrollRestoration = "manual"
    history.pushState({ [mark]: true }, "")
    history.scrollRestoration = "auto"
    before = true
  }
  function tidy() {
    // While the page is going away, the step back would start from the page that replaces it.
    if (!expected && !scope && !hidden) leave()
  }

  window.addEventListener(
    "popstate",
    () => {
      const now = held()
      const past = before && !now && location.pathname === page
      const forward = now && !before
      moved = before || now
      before = now
      // A page the buyer opened from here can lie beyond the entry of a pack that is no longer open.
      if (forward && !expected && !scope && window.navigation?.canGoForward)
        return history.forward()
      if (!past) return tidy()
      if (!leaving && !scope) {
        // No pack is open, so this Back was meant for the page.
        history.scrollRestoration = "auto"
        return history.back()
      }
      const stepped = !!leaving
      setTimeout(() => {
        if (held() || location.pathname !== page) return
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
    () => {
      hidden = false
      // The page can come back from the browser's cache before a step back has ended.
      arrived()
      tidy()
    },
    { signal },
  )
  // A reload keeps the entry, and the pack may not open again.
  tidy()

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
      if (step) tidy()
    },
    moved: () => moved,
  }
}
