import { mountAccountMenu } from "./account-menu"
import { clusters } from "./catalog"
import { openDeposit } from "./edition/deposit"
import { mountPrivy, onSession, session, signIn } from "./privy"
import type { PageId } from "./routes"
import { h } from "./ui"
import { warmIndex } from "./v3/api"
import { walletScope } from "./wallet-scope"

function mountHeaderDeposit(button: HTMLButtonElement, signal: AbortSignal) {
  let intent:
    | { event: MouseEvent; login: "none" | "pending" | "confirmed"; wasAuthenticated: boolean }
    | undefined
  const forget = () => {
    intent = undefined
  }
  const advance = () => {
    const pending = intent
    const active = session()
    if (!pending || !active.ready) return
    if (active.authenticated) pending.wasAuthenticated = true
    if (pending.login === "pending") return
    if (!active.authenticated) {
      if (pending.wasAuthenticated) return forget()
      if (pending.login === "confirmed") return
      pending.login = "pending"
      void signIn(undefined, () => launch(pending.event)).then((signedIn) => {
        if (intent !== pending) return
        if (!signedIn) return forget()
        pending.login = "confirmed"
        advance()
      })
      return
    }
    if (!walletScope()) return
    forget()
    openDeposit(pending.event, button)
  }
  function launch(event: MouseEvent) {
    if (intent || signal.aborted) return
    intent = { event, login: "none", wasAuthenticated: session().authenticated }
    advance()
  }
  const stop = onSession(advance)
  button.disabled = false
  button.addEventListener("click", launch, { signal })
  document.addEventListener("luster-route", forget, { signal })
  signal.addEventListener("abort", stop, { once: true })
}

// Fills the server-rendered page: the account button in the header, then the page's own module.
export function mountShellControls() {
  mountPrivy(clusters.devnet.rpc)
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
  const deposit = document.querySelector<HTMLButtonElement>("#header-deposit")
  if (deposit) mountHeaderDeposit(deposit, lifetime.signal)
  if (account && mobileSlot) mountAccountMenu(account, mobileSlot, lifetime.signal)
  return () => {
    lifetime.abort()
    document.removeEventListener("click", requestDraw)
    document.removeEventListener("keydown", dismiss)
  }
}

export function mountWalletControls(page: PageId | null) {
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
  load
    ?.then((m) => {
      settled()
      if (!lifetime.signal.aborted) return m.default(lifetime.signal)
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
