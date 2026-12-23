import { mountAccountMenu } from "./account-menu"
import { clusters } from "./clusters"
import { whenDocumentResumes } from "./document-resume"
import { prepareDrawAudio } from "./edition/draw-audio"
import {
  installFreeDrawIntent,
  primeLinkedDrawAudio,
  restLinkedDrawAudio,
} from "./edition/free-draw-intent"
import { bindMarketDeparture } from "./edition/market-departure-entry"
import { startPage } from "./idle"
import { noPress } from "./menu-press"
import { mountPrivy, onSession } from "./privy"
import type { PageId } from "./routes"
import { rememberSession } from "./session-hint"
import { h } from "./ui"
import { warmIndex } from "./v3/api"

// Fills the server-rendered page: the account button in the header, then the page's own module.
export function mountShellControls() {
  mountPrivy(clusters.devnet.rpc)
  // For pages rendered without the session, such as Profile: whether the visitor is known to be signed out.
  const stopSession = onSession(({ ready, authenticated }) => {
    document.documentElement.dataset.session = !ready ? "unknown" : authenticated ? "in" : "out"
    if (ready) rememberSession(authenticated)
  })
  warmIndex()
  const stopDraw = installFreeDrawIntent()
  const account = document.querySelector(".account")
  const lifetime = new AbortController()
  document.addEventListener("luster-draw-intent", primeLinkedDrawAudio, { signal: lifetime.signal })
  window.addEventListener("pagehide", restLinkedDrawAudio, { signal: lifetime.signal })
  if (account) mountAccountMenu(account, lifetime.signal)
  return () => {
    stopSession()
    lifetime.abort()
    restLinkedDrawAudio()
    stopDraw()
  }
}

// After the page's next frame. A module reads layout as it starts; once the frame has laid the new page out,
// those reads cost nothing, where before it they would lay the whole page out and hold the frame back.
const painted = () =>
  document.visibilityState === "hidden"
    ? Promise.resolve()
    : new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve)))

/** A buyer can start the draw from a link on Market, Profile or a coin. That click must find the sound prepared. */
function prepareLinkedDraw(signal: AbortSignal) {
  const links = "#content a[data-free-draw]"
  if (!document.querySelector(links)) return
  let preparing = false
  const stop = onSession(({ authenticated }) => {
    if (!authenticated || preparing) return
    preparing = true
    prepareDrawAudio(signal, links)
  })
  signal.addEventListener("abort", stop, { once: true })
}

/** Starts the page's own module. After a client-side commit it starts once the new page has been painted; a
 * loaded page is already on screen. */
export function mountWalletControls(page: PageId | null, committed = false) {
  const lifetime = new AbortController()
  if (page === "market") bindMarketDeparture(lifetime.signal)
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
          if (lifetime.signal.aborted) return
          prepareLinkedDraw(lifetime.signal)
          return m.default(lifetime.signal)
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
      window.addEventListener("pagehide", hide, { once: true, signal: lifetime.signal })
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          settled()
          if (leaving)
            whenDocumentResumes(() => !lifetime.signal.aborted && !pending.signal.aborted, report)
          else report()
        }),
      )
    })
  return () => {
    lifetime.abort()
  }
}
