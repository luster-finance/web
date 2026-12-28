import { mountAccountMenu } from "./account-menu"
import { clusters } from "./clusters"
import { whenDocumentResumes } from "./document-resume"
import { shownDrawAmounts } from "./edition/draw-amounts"
import {
  discardLinkedDraw,
  rememberDrawAccount,
  rememberLinkedDrawWallet,
  rememberTabAccount,
  tabAccountKey,
} from "./edition/draw-intent"
import {
  drawIntentSettings,
  installFreeDrawIntent,
  primeLinkedDrawAudio,
  restLinkedDrawAudio,
  type ObservedDrawAccount,
} from "./edition/free-draw-intent"
import { bindMarketDeparture } from "./edition/market-departure-entry"
import { startPage } from "./idle"
import { noPress, openingAccount } from "./menu-press"
import { mountPrivy, onSession, session } from "./privy"
import type { PageId } from "./routes"
import { rememberSession } from "./session-hint"
import { h } from "./ui"
import { warmIndex } from "./v3/api"
import { walletScope } from "./wallet-scope"

function lastTabAccount() {
  try {
    return JSON.parse(sessionStorage.getItem(tabAccountKey) ?? "null") ?? undefined
  } catch {}
}

function readDrawAccount(account = walletScope()): ObservedDrawAccount {
  const { ready, authenticated, user, wallet } = session()
  if (!ready) return
  if (!authenticated) return null
  if (account) return account
  if (user?.id) {
    const address = wallet.kind === "unselected" || wallet.kind === "creating" ? null : undefined
    return { user: user.id, address }
  }
}

// Fills the server-rendered page: the account button in the header, then the page's own module.
export function mountShellControls() {
  mountPrivy(clusters.devnet.rpc)
  openingAccount(lastTabAccount())
  let buyerId: string | null | undefined
  // For pages rendered without the session, such as Profile: whether the visitor is known to be signed out.
  const stopSession = onSession(({ ready, authenticated, user }) => {
    document.documentElement.dataset.session = !ready ? "unknown" : authenticated ? "in" : "out"
    if (!ready) return
    const nextBuyerId = authenticated ? (user?.id ?? null) : undefined
    const buyerChanged = buyerId !== undefined && buyerId !== nextBuyerId
    if ((!authenticated || buyerChanged) && discardLinkedDraw("signedIn")) restLinkedDrawAudio()
    buyerId = nextBuyerId
    rememberSession(authenticated)
    const account = walletScope()
    const tabAccount = account ?? (authenticated ? { user: user?.id ?? null, address: null } : null)
    openingAccount(tabAccount)
    rememberTabAccount(tabAccount)
    document.dispatchEvent(
      new CustomEvent("luster-draw-account", { detail: readDrawAccount(account) }),
    )
    if (account) rememberLinkedDrawWallet(account)
    if (account || !authenticated || buyerChanged) rememberDrawAccount(account)
  })
  warmIndex()
  const stopDraw = installFreeDrawIntent(
    drawIntentSettings,
    () => {
      const account = readDrawAccount()
      if (account && account.address === undefined) return
      return account
    },
    shownDrawAmounts,
  )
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

/** Starts the page's own module. After a client-side commit it starts once the new page has been painted; a
 * loaded page is already on screen. */
export function mountWalletControls(page: PageId | null, committed = false) {
  const lifetime = new AbortController()
  if (page === "market" || page === "gacha") bindMarketDeparture(lifetime.signal)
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
