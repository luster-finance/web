import { mountAccountMenu } from "./account-menu"
import { clusters } from "./catalog"
import { startPage } from "./idle"
import { noPress } from "./menu-press"
import { mountPrivy, onSession } from "./privy"
import type { PageId } from "./routes"
import { h } from "./ui"
import { warmIndex } from "./v3/api"

// Fills the server-rendered page: the account button in the header, then the page's own module.
export function mountShellControls() {
  mountPrivy(clusters.devnet.rpc)
  // For pages rendered without the session, such as Profile: whether the visitor is known to be signed out.
  const stopSession = onSession(({ ready, authenticated }) => {
    document.documentElement.dataset.session = !ready ? "unknown" : authenticated ? "in" : "out"
  })
  warmIndex()
  const toggle = document.getElementById("menu-toggle")
  const closeMenu = () => toggle?.setAttribute("aria-expanded", "false")
  if (toggle)
    toggle.onclick = () =>
      toggle.setAttribute("aria-expanded", String(toggle.getAttribute("aria-expanded") !== "true"))
  const dismiss = (event: KeyboardEvent) => {
    if (
      event.key === "Escape" &&
      !document.getElementById("pref-panel") &&
      toggle?.getAttribute("aria-expanded") === "true"
    ) {
      closeMenu()
      toggle.focus()
    }
  }
  document.addEventListener("keydown", dismiss)
  const requestDraw = (event: MouseEvent) => {
    const link =
      event.target instanceof Element &&
      event.target.closest<HTMLAnchorElement>("a[data-free-draw]")
    if (
      !link ||
      event.defaultPrevented ||
      event.button ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return
    try {
      sessionStorage.setItem(
        "luster-open-free",
        JSON.stringify({
          at: Date.now(),
          source: location.pathname,
          target: link.href,
        }),
      )
    } catch {}
  }
  document.addEventListener("click", requestDraw)
  const account = document.querySelector(".account")
  const mobileSlot = document.getElementById("menu-account-slot")
  const lifetime = new AbortController()
  if (account && mobileSlot) mountAccountMenu(account, mobileSlot, lifetime.signal)
  return () => {
    stopSession()
    lifetime.abort()
    document.removeEventListener("click", requestDraw)
    document.removeEventListener("keydown", dismiss)
  }
}

// After the page's next frame. A module reads layout as it starts; once the frame has laid the new page out,
// those reads cost nothing, where before it they would lay the whole page out and hold the frame back.
const painted = () =>
  document.visibilityState === "hidden"
    ? Promise.resolve()
    : new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve)))

/** Starts the page's own module. After a client-side commit it starts once the new page has been painted; a
 * loaded page is already on screen. */
export function mountWalletControls(page: PageId | null, committed = false) {
  const load =
    page === "gacha"
      ? import("./edition/market")
      : page === "market"
        ? import("./edition/coin-grid")
        : page === "coin"
          ? import("./edition/coin-page")
          : page === "profile"
            ? import("./edition/profile")
            : null
  const lifetime = new AbortController()
  let leaving = false
  const beforeUnload = () => {
    leaving = true
  }
  const settled = () => window.removeEventListener("beforeunload", beforeUnload)
  if (load) window.addEventListener("beforeunload", beforeUnload, { signal: lifetime.signal })
  else startPage()
  load
    ?.then((m) => {
      settled()
      if (lifetime.signal.aborted) return
      startPage()
      // A press made while the module waits for the frame is pending too, so the press check comes last.
      return (committed ? painted() : Promise.resolve())
        .then(() => noPress(lifetime.signal))
        .then(() => {
          if (!lifetime.signal.aborted) return m.default(lifetime.signal)
        })
    })
    .catch((error) => {
      if (lifetime.signal.aborted) return
      const pending = new AbortController()
      const hide = (event: PageTransitionEvent) => {
        pending.abort()
        if (event.persisted)
          window.addEventListener("pageshow", () => location.reload(), {
            once: true,
            signal: lifetime.signal,
          })
      }
      const report = () => {
        if (lifetime.signal.aborted || pending.signal.aborted) return
        window.removeEventListener("pagehide", hide)
        console.error(error)
        document
          .getElementById("content")
          ?.prepend(
            h(
              "p",
              { className: "notice error", role: "alert" },
              "This page could not load. Reload it; the site may be updating.",
            ),
          )
      }
      // A 204 leaves this document in place. WebKit resumes resource loading in that case;
      // while it is replacing the document even an in-memory image cannot load.
      const whenResumed = () => {
        if (lifetime.signal.aborted || pending.signal.aborted) return
        const image = new Image()
        image.onload = report
        image.onerror = () => window.setTimeout(whenResumed, 250)
        image.src =
          "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='1' height='1'/>"
      }
      window.addEventListener("pagehide", hide, { once: true, signal: lifetime.signal })
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          settled()
          if (leaving) whenResumed()
          else report()
        }),
      )
    })
  return () => {
    lifetime.abort()
  }
}
