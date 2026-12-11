import { clusters } from "./catalog"
import { openDeposit, readBalance, solBalance, walletBalance } from "./edition/deposit"
import { mountPrivy, onSession, signIn } from "./privy"
import type { PageId } from "./routes"
import { h, short } from "./ui"

// Fills the server-rendered page: the account button in the header, then the page's own module.
export function mountWalletControls(page: PageId | null) {
  mountPrivy(clusters.devnet.rpc)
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
      sessionStorage.setItem("luster-open-free", String(Date.now()))
    } catch {}
  }
  document.addEventListener("click", requestDraw)
  const account = document.querySelector(".account")
  let address: string | undefined
  const balanceButton = h("button", {
    type: "button",
    className: "btn btn-secondary small fund-button",
    ariaLabel: "Add SOL",
    onclick: openDeposit,
  })
  const paintBalance = () => {
    balanceButton.textContent = solBalance(walletBalance()) + " +"
  }
  document.addEventListener("luster-balance", paintBalance)
  const unsubscribe =
    account &&
    onSession((s) => {
      if (address !== s.wallet?.address) {
        address = s.wallet?.address
        paintBalance()
        if (address) void readBalance(address).catch(() => {})
      }
      if (!s.ready) return account.replaceChildren(h("span", { className: "sk sk-pill" }))
      if (!s.authenticated)
        return account.replaceChildren(
          h(
            "button",
            {
              type: "button",
              className: "btn btn-primary small sign-in",
              onclick: () => signIn().catch(() => {}),
            },
            "Sign in",
          ),
        )
      account.replaceChildren(
        ...(s.wallet ? [balanceButton] : []),
        h(
          "a",
          { className: "btn btn-secondary small", href: "/profile", ariaLabel: "Your profile" },
          h("span", { className: "dot-ok", ariaHidden: "true" }),
          s.wallet
            ? [
                h("span", { className: "data wallet-full" }, short(s.wallet.address)),
                h(
                  "span",
                  { className: "data wallet-short" },
                  s.wallet.address.slice(0, 3) + "…" + s.wallet.address.slice(-3),
                ),
              ]
            : h("span", {}, "Signed in"),
        ),
      )
    })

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
      if (!lifetime.signal.aborted) return m.default()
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
    document.removeEventListener("luster-balance", paintBalance)
    document.removeEventListener("click", requestDraw)
    document.removeEventListener("keydown", dismiss)
    unsubscribe?.()
  }
}
