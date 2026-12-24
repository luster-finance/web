import { copyButton } from "./copy-button"
import { openDeposit, readBalance, solBalance, walletBalance } from "./edition/deposit"
import { clearLinkedDrawIntent } from "./edition/free-draw-intent"
import { openSheet, restoreSheetFocus, type Sheet, waitForSheetExit } from "./edition/sheet"
import { setText } from "./i18n/browser"
import { onSession, signIn, signOut } from "./privy"
import { h, short } from "./ui"
import { walletScope } from "./wallet-scope"

function lineIcon(size: number, d: string) {
  const ns = "http://www.w3.org/2000/svg"
  const icon = document.createElementNS(ns, "svg")
  icon.setAttribute("aria-hidden", "true")
  icon.setAttribute("width", "16")
  icon.setAttribute("height", "16")
  icon.setAttribute("viewBox", `0 0 ${size} ${size}`)
  const path = document.createElementNS(ns, "path")
  path.setAttribute("d", d)
  path.setAttribute("fill", "none")
  path.setAttribute("stroke", "currentColor")
  path.setAttribute("stroke-width", "1.5")
  path.setAttribute("stroke-linecap", "round")
  path.setAttribute("stroke-linejoin", "round")
  icon.append(path)
  return icon
}

function avatar(wallet: ReturnType<typeof walletScope>, signal: AbortSignal, size: 32 | 40 = 40) {
  const slot = h(
    "span",
    { className: "account-avatar", ariaHidden: "true" },
    lineIcon(24, "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2m12-13a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z"),
  )
  if (wallet)
    void import("@metamask/jazzicon")
      .then(({ default: jazzicon }) => {
        if (signal.aborted || !slot.isConnected || walletScope() !== wallet) return
        const seed = Array.from(
          new TextEncoder().encode(wallet.address.normalize("NFKC").toLowerCase()),
        )
        slot.replaceChildren(jazzicon(size - 4, seed))
      })
      .catch(() => {
        // Keep the person icon if the chunk cannot load or the image cannot be drawn.
      })
  return slot
}
const addIcon = () => lineIcon(24, "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM8 12h8m-4-4v8")
const coinsIcon = () =>
  lineIcon(
    24,
    "M2 7c0-2.2 4.5-4 10-4s10 1.8 10 4-4.5 4-10 4S2 9.2 2 7Zm0 0v5c0 2.2 4.5 4 10 4s10-1.8 10-4V7M2 12v5c0 2.2 4.5 4 10 4s10-1.8 10-4v-5",
  )
const signOutIcon = () =>
  lineIcon(24, "M11 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h6m-1-8h11m-4-4 4 4-4 4")

function focusFirst(menu: HTMLElement, press?: MouseEvent) {
  // WebKit draws a ring on script focus unless the last focus came from a click, and pressing a trigger that already
  // holds focus does not count. A key press on the trigger is a click with detail 0 and keeps its ring.
  const options = press?.detail
    ? { preventScroll: true, focusVisible: false }
    : { preventScroll: true }
  menu.querySelector<HTMLElement>('[role="menuitem"]')?.focus(options)
}

export function mountAccountMenu(account: Element, signal: AbortSignal) {
  const phone = matchMedia("(max-width: 639px)")
  let trigger: HTMLButtonElement | undefined
  let active: { menu: HTMLElement; sheet?: Sheet; stopExit?: () => void } | undefined
  let scope: ReturnType<typeof walletScope>
  let state: "waiting" | "guest" | "member" | undefined
  const menuChanged = (expanded: boolean) => {
    trigger?.setAttribute("aria-expanded", String(expanded))
    document.dispatchEvent(new Event("luster-header-menu"))
  }
  const disposeMenu = () => {
    const view = active
    if (!view) return
    active = undefined
    if (view.sheet) {
      view.sheet.dispose()
      trigger?.setAttribute("aria-expanded", "false")
    } else {
      view.stopExit?.()
      view.menu.remove()
      menuChanged(false)
    }
  }
  const close = (focus = false, event?: MouseEvent | KeyboardEvent) => {
    const view = active
    if (!view || view.stopExit) return
    if (view.sheet) return view.sheet.close(event)
    const from = trigger
    const tab = event instanceof KeyboardEvent && event.key === "Tab"
    if (focus && tab) restoreSheetFocus(from, event)
    view.menu.inert = true
    view.stopExit = waitForSheetExit(view.menu, () => {
      const focused = document.activeElement
      view.menu.remove()
      if (active === view) active = undefined
      if (focus && !tab && (focused === document.body || view.menu.contains(focused)))
        restoreSheetFocus(from, event)
    })
    menuChanged(false)
  }
  const requestSignOut = (event: MouseEvent) => {
    close(true, event)
    clearLinkedDrawIntent()
    void signOut().catch(() => {})
  }

  const open = (event?: MouseEvent) => {
    if (active && !active.stopExit) return close(true, event)
    trigger?.dispatchEvent(new Event("luster-header-menu-opening", { bubbles: true }))
    if (active?.stopExit) {
      active.stopExit()
      active.stopExit = undefined
      active.menu.inert = false
      focusFirst(active.menu, event)
      menuChanged(true)
      return
    }
    const address = scope?.address
    const openedFor = scope
    const balance = h(
      "span",
      { className: "data account-balance", id: "account-balance", ariaLive: "polite" },
      solBalance(walletBalance()),
    )
    const copy: HTMLButtonElement | null = address
      ? copyButton({
          value: address,
          className: "account-copy",
          attrs: { role: "menuitem", tabIndex: -1 },
          isCurrent: () =>
            active?.menu === menu &&
            !menu.inert &&
            (!active.sheet || active.sheet.isOpen) &&
            walletScope() === openedFor &&
            !signal.aborted,
          onCopied: (event) => close(true, event),
        })
      : null
    const add = h(
      "button",
      {
        role: "menuitem",
        type: "button",
        tabIndex: -1,
        ariaLabel: "Add SOL",
        ariaDescribedby: "account-balance",
        onclick: (event: MouseEvent) => {
          const from = trigger
          if (!from) return
          const wasPhone = phone.matches
          close(false, event)
          openDeposit(event, {
            trigger: from,
            open(press) {
              if (
                signal.aborted ||
                trigger !== from ||
                walletScope() !== openedFor ||
                phone.matches !== wasPhone
              )
                return
              // The previous Wallet can still be exiting if Add SOL was dismissed immediately.
              disposeMenu()
              open(press)
              const view = active
              if (!view || view.sheet || document.activeElement !== document.body) return

              // WebKit can keep the page inert until it renders the dialog's removal.
              const focusIfUnclaimed = () => {
                document.removeEventListener("focusin", cancelFocus, true)
                if (
                  active === view &&
                  !view.stopExit &&
                  view.menu.isConnected &&
                  document.activeElement === document.body &&
                  !document.querySelector("dialog[open]")
                )
                  focusFirst(view.menu, press)
              }
              let frame = requestAnimationFrame(() => {
                frame = requestAnimationFrame(focusIfUnclaimed)
              })
              const cancelFocus = () => cancelAnimationFrame(frame)
              document.addEventListener("focusin", cancelFocus, {
                capture: true,
                once: true,
                signal,
              })
            },
          })
        },
      },
      addIcon(),
      h("span", {}, "Add SOL"),
      balance,
    )
    const profile = h(
      "a",
      {
        href: "/profile",
        role: "menuitem",
        tabIndex: -1,
        onclick: (event: MouseEvent) => {
          if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey)
            close(true, event)
        },
      },
      coinsIcon(),
      h("span", {}, "Your coins"),
    )
    const logout = h(
      "button",
      { role: "menuitem", type: "button", tabIndex: -1, onclick: requestSignOut },
      signOutIcon(),
      h("span", {}, "Sign out"),
    )
    const rows = copy ? [copy, add, profile, logout] : [profile, logout]
    const menu = h(
      "div",
      { id: "account-menu", className: "account-menu", role: "menu", ariaLabel: "Account" },
      address
        ? h(
            "div",
            { className: "account-identity", role: "presentation" },
            avatar(openedFor, signal, 32),
            h("span", { className: "data" }, short(address)),
            copy,
          )
        : null,
      address ? add : null,
      profile,
      h("hr", { role: "separator" }),
      logout,
    )
    menu.onkeydown = (event) => {
      const index = rows.findIndex((row) => row === document.activeElement)
      const next = {
        ArrowDown: (index + 1) % rows.length,
        ArrowUp: (index + rows.length - 1) % rows.length,
        Home: 0,
        End: rows.length - 1,
      }[event.key]
      if (next !== undefined) {
        event.preventDefault()
        rows[next]?.focus({ preventScroll: true })
      } else if (event.key === "Escape") {
        event.preventDefault()
        event.stopPropagation()
        close(true, event)
      } else if (event.key === "Tab" && !phone.matches) {
        close(true, event)
      }
    }
    if (phone.matches) {
      if (event?.detail) menu.dataset.pointerOpen = ""
      const sheet = openSheet("Account", menu, {
        title: "",
        opener: trigger,
        onClose: () => {
          if (active?.menu === menu) {
            active = undefined
            trigger?.setAttribute("aria-expanded", "false")
          }
        },
      })
      sheet.dialog.id = "account-sheet"
      sheet.dialog.classList.add("account-sheet")
      if (event?.detail)
        sheet.dialog.addEventListener("keydown", () => delete menu.dataset.pointerOpen, {
          capture: true,
          once: true,
        })
      active = { menu, sheet }
    } else {
      account.append(menu)
      active = { menu }
      menuChanged(true)
    }
    trigger?.setAttribute("aria-expanded", "true")
    focusFirst(menu, event)
    if (address)
      void readBalance(address).then(
        (value) => {
          if (active?.menu === menu && walletScope() === openedFor)
            setText(balance, solBalance(value))
        },
        () => {},
      )
  }

  document.addEventListener(
    "click",
    (event) => {
      if (
        active &&
        !active.sheet &&
        event.target instanceof Element &&
        !event.target.closest(".operation-toast, .menu-trigger") &&
        !account.contains(event.target)
      )
        close(
          document.activeElement === document.body || active.menu.contains(document.activeElement),
          event,
        )
    },
    { signal },
  )
  document.addEventListener(
    "luster-header-menu-opening",
    (event) => {
      if (event.target === trigger) return
      close()
    },
    { signal },
  )
  document.addEventListener(
    "keydown",
    (event) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        active &&
        !active.sheet &&
        !active.stopExit
      ) {
        event.preventDefault()
        close(true, event)
      }
    },
    { signal },
  )
  document.addEventListener("luster-route", disposeMenu, { signal })
  window.addEventListener("pagehide", disposeMenu, { signal })
  phone.addEventListener(
    "change",
    () => {
      const restore = active?.menu.contains(document.activeElement) || active?.sheet?.dialog.open
      disposeMenu()
      if (restore) trigger?.focus({ preventScroll: true })
      trigger?.setAttribute("aria-haspopup", phone.matches ? "dialog" : "menu")
      trigger?.setAttribute("aria-controls", phone.matches ? "account-sheet" : "account-menu")
    },
    { signal },
  )
  const stop = onSession((session) => {
    const next = session.authenticated ? "member" : session.ready ? "guest" : "waiting"
    const nextScope = walletScope()
    if (next === state && nextScope === scope) return
    const hadModal = active?.sheet?.dialog.open
    const restoreFocus =
      next === "guest" &&
      (account.contains(document.activeElement) ||
        hadModal ||
        (active?.stopExit && document.activeElement === document.body))
    state = next
    account.setAttribute("aria-busy", String(next === "waiting"))
    scope = nextScope
    disposeMenu()
    trigger = undefined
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
        "SIGN IN",
      )
      account.replaceChildren(button)
      if (restoreFocus) {
        button.focus({ preventScroll: true })
        if (hadModal) {
          requestAnimationFrame(() => {
            // WebKit can reset focus after the touch that removed the modal.
            if (!signal.aborted && button.isConnected && document.activeElement === document.body)
              button.focus({ preventScroll: true })
          })
        }
      }
    } else {
      trigger = h(
        "button",
        {
          type: "button",
          className: "btn account-trigger",
          ariaLabel: "Account",
          ariaHaspopup: phone.matches ? "dialog" : "menu",
          ariaExpanded: "false",
          ariaControls: phone.matches ? "account-sheet" : "account-menu",
          onclick: open,
          onkeydown: (event: KeyboardEvent) => {
            if (event.key === "ArrowDown" && (!active || active.stopExit)) {
              event.preventDefault()
              open()
            }
          },
        },
        avatar(scope, signal),
      )
      account.replaceChildren(trigger)
    }
  })
  signal.addEventListener(
    "abort",
    () => {
      stop()
      disposeMenu()
    },
    { once: true },
  )
}
