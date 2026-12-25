/** The header shows its surface once the page has scrolled this far, as the LP's header does. */
const headerScrolledOffset = 30
/** One step longer than the header is tall is a jump, such as Back to a scrolled page, and not a visitor scrolling. */
const headerJump = 72

function installHeaderScroll(offset: number, jump: number) {
  const root = document.documentElement
  const key = () => "luster-header-scrolled:" + location.pathname
  let last = scrollY
  // Back inside the app restores the position without a new document. Until the visitor scrolls, any move is that one.
  let restoring = false
  const mark = () => {
    const y = scrollY
    const jumped = restoring || Math.abs(y - last) > jump
    last = y
    if (y <= offset) root.removeAttribute("data-scrolled")
    else if (jumped) root.setAttribute("data-scrolled", "at-once")
    else if (!root.hasAttribute("data-scrolled")) root.setAttribute("data-scrolled", "")
  }
  // Back and reload paint the restored position one frame before the scroll event, so the page that was left scrolled
  // says so itself. `pageshow` corrects it when the page opens at the top after all.
  try {
    const [entry] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[]
    if (entry?.type !== "navigate" && sessionStorage.getItem(key()))
      root.setAttribute("data-scrolled", "at-once")
  } catch {}
  addEventListener("pagehide", () => {
    try {
      if (scrollY > offset) sessionStorage.setItem(key(), "1")
      else sessionStorage.removeItem(key())
    } catch {}
  })
  addEventListener("popstate", () => {
    restoring = true
  })
  for (const type of ["wheel", "touchstart", "pointerdown", "keydown"])
    addEventListener(
      type,
      () => {
        restoring = false
      },
      { capture: true, passive: true },
    )
  addEventListener("scroll", mark, { passive: true })
  addEventListener("pageshow", mark)
}

// Runs in <head>, before the page's modules. The surface fades in as a visitor scrolls, and is there at once after a jump,
// so a page that opens part way down never shows its text through a clear header.
export const headerScrollScript = `(${installHeaderScroll.toString()})(${headerScrolledOffset},${headerJump});`
