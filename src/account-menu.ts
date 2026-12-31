import { copyButton } from "./copy-button"
import { openDeposit, readBalance, walletBalance } from "./edition/deposit"
import { clearLinkedDrawIntent } from "./edition/free-draw-intent"
import { solBalance } from "./edition/wallet-balance-display"
import { setText } from "./i18n/browser"
import { onSession, signIn, signOut } from "./privy"
import {
  closeSiteMenu,
  focusMenuRow,
  headerMenuView,
  leaveSiteMenu,
  menuRows,
  onSiteMenu,
  openedSiteMenu,
  openSiteMenu,
} from "./site-menu"
import { h, short } from "./ui"
import { walletScope } from "./wallet-scope"

const icons = {
  person: "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2m12-13a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z",
  wallet:
    "M19 7V5a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v3M3 6v12a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-3M18 12a2 2 0 0 0 0 4h4v-4h-4Z",
  add: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM8 12h8m-4-4v8",
  coins:
    "M2 7c0-2.2 4.5-4 10-4s10 1.8 10 4-4.5 4-10 4S2 9.2 2 7Zm0 0v5c0 2.2 4.5 4 10 4s10-1.8 10-4V7M2 12v5c0 2.2 4.5 4 10 4s10-1.8 10-4v-5",
  signOut: "M11 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h6m-1-8h11m-4-4 4 4-4 4",
  onward: "m9 6 6 6-6 6",
}

function lineIcon(name: keyof typeof icons, className = "") {
  const ns = "http://www.w3.org/2000/svg"
  const icon = document.createElementNS(ns, "svg")
  icon.setAttribute("aria-hidden", "true")
  icon.setAttribute("viewBox", "0 0 24 24")
  if (className) icon.setAttribute("class", className)
  const path = document.createElementNS(ns, "path")
  path.setAttribute("d", icons[name])
  icon.append(path)
  return icon
}

function avatar(wallet: ReturnType<typeof walletScope>, signal: AbortSignal) {
  const slot = h("span", { className: "account-avatar", ariaHidden: "true" }, lineIcon("person"))
  if (wallet)
    void import("@metamask/jazzicon")
      .then(({ default: jazzicon }) => {
        if (signal.aborted || !slot.isConnected || walletScope() !== wallet) return
        const seed = Array.from(
          new TextEncoder().encode(wallet.address.normalize("NFKC").toLowerCase()),
        )
        slot.replaceChildren(jazzicon(33, seed))
      })
      .catch(() => {
        // Keep the person icon if the chunk cannot load or the image cannot be drawn.
      })
  return slot
}

const menuItem = { role: "menuitem", tabIndex: -1, className: "menu-row" }

/** Fills in who is here: the header's button, and the menu's rows for the account and for signing out. */
export function mountAccountMenu(account: Element, signal: AbortSignal) {
  const panel = document.getElementById("site-menu-panel")
  const accountRows = document.getElementById("menu-account")
  const signOutRow = document.getElementById("menu-sign-out")
  if (!panel || !accountRows || !signOutRow) return
  const placeholder = Array.from(accountRows.children)
  let trigger: HTMLButtonElement | undefined
  let balance: HTMLElement | undefined
  let scope: ReturnType<typeof walletScope>
  let state: "waiting" | "guest" | "member" | undefined

  const paintBalance = () => {
    const opened = openedSiteMenu()
    if (!balance || walletScope() !== scope || !opened || opened.view === "site") return
    const known = walletBalance()
    if (known === undefined)
      balance.replaceChildren(h("span", { className: "sk", ariaHidden: "true" }, "0.0000 SOL"))
    else setText(balance, solBalance(known))
  }
  document.addEventListener("luster-balance", paintBalance, { signal })

  const memberRows = () => {
    const openedFor = scope
    const profile = h(
      "a",
      { ...menuItem, href: "/profile" },
      lineIcon("coins"),
      h("span", {}, "Your coins"),
      lineIcon("onward", "menu-end"),
    )
    const add = h(
      "button",
      {
        ...menuItem,
        type: "button",
        ariaDescribedby: openedFor ? "account-balance" : undefined,
        onclick: (event: MouseEvent) => {
          const opened = openedSiteMenu()
          if (!opened) return
          const { opener: from, view } = opened
          const resumeItem = view === "account" && event.detail === 0
          const current = () => !signal.aborted && walletScope() === openedFor && from.isConnected
          leaveSiteMenu()
          openDeposit(event, {
            trigger: from,
            // A press on the button behind the leaving sheet opens the menu again.
            open(press) {
              if (current()) openSiteMenu(from, press)
            },
            restoreFocus: resumeItem
              ? (press) => {
                  if (!current() || headerMenuView(from) !== "account") return false
                  openSiteMenu(from, press, add)
                  return true
                }
              : undefined,
          })
        },
      },
      lineIcon("add"),
      h("span", {}, "Add SOL"),
      lineIcon("onward", "menu-end"),
    )
    if (!openedFor) return [add, profile]
    balance = h("span", { className: "data menu-end", id: "account-balance", ariaLive: "polite" })
    return [
      h(
        "div",
        { className: "menu-row", role: "presentation" },
        lineIcon("wallet"),
        h("span", { className: "data" }, short(openedFor.address)),
        copyButton({
          value: openedFor.address,
          attrs: { role: "menuitem", tabIndex: -1 },
          isCurrent: () => walletScope() === openedFor && !signal.aborted,
          getContext: openedSiteMenu,
          onCopied: closeSiteMenu,
        }),
        balance,
      ),
      add,
      profile,
    ]
  }

  const signOutButton = () =>
    h(
      "button",
      {
        ...menuItem,
        type: "button",
        onclick: (event: MouseEvent) => {
          closeSiteMenu(event)
          clearLinkedDrawIntent()
          void signOut().catch(() => {})
        },
      },
      lineIcon("signOut"),
      h("span", {}, "Sign out"),
    )

  const syncMenu = () => {
    const opened = openedSiteMenu()
    const showAccount = !!opened && opened.view !== "site"
    trigger?.setAttribute("aria-expanded", String(showAccount))
    if (showAccount && scope) {
      paintBalance()
      void readBalance(scope.address, true, { signal }).catch(() => {})
    }
  }
  const stopMenu = onSiteMenu(syncMenu)
  const stopSession = onSession((session) => {
    const next = session.authenticated ? "member" : session.ready ? "guest" : "waiting"
    const nextScope = walletScope()
    if (next === state && nextScope === scope) return
    const focused = document.activeElement
    const restoreFocus = next === "guest" && account.contains(focused)
    const restoreRow = accountRows.contains(focused) || signOutRow.contains(focused)
    state = next
    scope = nextScope
    if (next !== "member") trigger = undefined
    balance = undefined
    account.setAttribute("aria-busy", String(next === "waiting"))
    accountRows.setAttribute("aria-busy", String(next === "waiting"))
    accountRows.replaceChildren(
      ...(next === "waiting" ? placeholder : next === "member" ? memberRows() : []),
    )
    signOutRow.replaceChildren(...(next === "member" ? [signOutButton()] : []))
    if (next === "waiting") {
      account.replaceChildren(h("span", { className: "sk sk-pill", ariaHidden: "true" }))
    } else if (next === "guest") {
      const button = h(
        "button",
        {
          type: "button",
          className: "btn btn-secondary sign-in",
          onclick: () => signIn().catch(() => {}),
        },
        "Sign in",
      )
      account.replaceChildren(button)
      if (restoreFocus) button.focus({ preventScroll: true })
    } else {
      // The wallet can arrive after the sign-in. The button stays, so a press or the focus on it is not lost.
      trigger ??= h("button", {
        type: "button",
        className: "btn account-trigger",
        ariaLabel: "Account",
        ariaHaspopup: "menu",
        ariaControls: "site-menu-panel",
      })
      trigger.replaceChildren(avatar(scope, signal))
      if (!trigger.isConnected) account.replaceChildren(trigger)
    }
    if (next !== "member" && openedSiteMenu()?.view === "account") closeSiteMenu()
    syncMenu()
    if (restoreRow && openedSiteMenu()) focusMenuRow(panel, menuRows(panel)[0])
  })
  signal.addEventListener(
    "abort",
    () => {
      stopMenu()
      stopSession()
      accountRows.replaceChildren(...placeholder)
    },
    { once: true },
  )
}
