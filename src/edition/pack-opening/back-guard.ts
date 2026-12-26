/** Marks the history entry that Back takes while a pack is open. */
const mark = "lusterPack"
const held = () => !!(history.state as Record<string, unknown> | null)?.[mark]

// A traversal ends in a later task. A second one in between would leave the page.
let leaving = false
function leave() {
  if (leaving || !held()) return
  leaving = true
  window.addEventListener("popstate", () => (leaving = false), { once: true, capture: true })
  history.back()
}

export type BackGuard = {
  /** Gives Back an entry of its own until `release`. */
  hold(): void
  /** Takes that entry away again, so that the next Back leaves the page as before. */
  release(): void
  /** Whether the latest Back or Forward only moved between that entry and the page's own. */
  moved(): boolean
}

/**
 * Keeps one Back on the page while a pack is open. No page can stop the swipe from the edge of an iPhone or the back
 * gesture of Android, and in a wallet's browser either comes easily while the pack is torn.
 */
export function backGuard(signal: AbortSignal): BackGuard {
  let scope: AbortController | undefined
  let hidden = false
  let before = held()
  let moved = false

  // Browsers skip an entry that a script adds without a recent press, and approving in the wallet can take longer than
  // that. Then the next press on the pack adds it. After a Back it takes a new press too, so a second Back leaves.
  function take() {
    if (leaving || held() || navigator.userActivation?.isActive === false) return
    // The router scrolls to the address's hash when it comes back to an entry without a position.
    history.replaceState({ ...history.state, __vinext_scrollY: scrollY }, "")
    history.pushState({ [mark]: true }, "")
    before = true
  }
  function tidy() {
    // While the page is going away, the step back would start from the page that replaces it.
    if (!scope && !hidden) leave()
  }

  window.addEventListener(
    "popstate",
    () => {
      const now = held()
      moved = before || now
      before = now
      tidy()
    },
    { signal },
  )
  window.addEventListener("pagehide", () => (hidden = true), { signal })
  window.addEventListener(
    "pageshow",
    () => {
      hidden = false
      tidy()
    },
    { signal },
  )
  // A reload keeps the entry, and the pack may not open again.
  tidy()

  return {
    hold() {
      scope?.abort()
      scope = new AbortController()
      take()
      for (const type of ["pointerup", "click", "keydown"])
        window.addEventListener(type, take, { capture: true, signal: scope.signal })
    },
    release() {
      scope?.abort()
      scope = undefined
      tidy()
    },
    moved: () => moved,
  }
}
