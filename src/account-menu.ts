import { copyButton } from "./copy-button"
import { openDeposit, readBalance, solBalance, walletBalance } from "./edition/deposit"
import { openSheet, type Sheet } from "./edition/sheet"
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

export function mountAccountMenu(account: Element, signal: AbortSignal) {
  const phone = matchMedia("(max-width: 639px)")
  let trigger: HTMLButtonElement | undefined
  type View = {
    menu: HTMLElement
    rows: HTMLElement[]
    scope: ReturnType<typeof walletScope>
    sheet?: Sheet
  }
  let active: View | undefined
  let closingSheet: Sheet | undefined
  // The desktop menu while its exit runs. Opening again in that time takes it back from where it is.
  let closing: View | undefined
  let exit = 0
  let focusGuest: (() => void) | undefined
  let scope: ReturnType<typeof walletScope>
  let state: "waiting" | "guest" | "member" | undefined
  const finishClose = () => {
    closing?.menu.remove()
    closing = undefined
  }
  const close = (focus = false, animate = true, event?: MouseEvent | KeyboardEvent) => {
    const view = active
    if (!view) return
    active = undefined
    trigger?.setAttribute("aria-expanded", "false")
    if (view.sheet) {
      closingSheet = view.sheet
      view.sheet.close(event, animate)
    } else {
      finishClose()
      view.menu.inert = true
      view.menu.dataset.closing = ""
      const exits = animate
        ? view.menu.getAnimations().filter((motion) => motion instanceof CSSTransition)
        : []
      if (exits.length) {
        const turn = ++exit
        closing = view
        void Promise.allSettled(exits.map((motion) => motion.finished)).then(() => {
          // A menu taken back during its exit, or closed again since, is no longer this exit's to remove.
          if (closing === view && turn === exit) finishClose()
        })
      } else view.menu.remove()
      document.dispatchEvent(new Event("luster-header-menu"))
      if (focus) trigger?.focus({ preventScroll: true })
    }
  }
  const requestSignOut = (event: MouseEvent) => {
    close(true, true, event)
    void signOut().catch(() => {})
  }

  const open = (event?: MouseEvent) => {
    if (active) return close(true, true, event)
    trigger?.dispatchEvent(new Event("luster-header-menu-opening", { bubbles: true }))
    if (closing && closing.scope === scope && !phone.matches) {
      const view = closing
      closing = undefined
      view.menu.inert = false
      delete view.menu.dataset.closing
      active = view
      document.dispatchEvent(new Event("luster-header-menu"))
      trigger?.setAttribute("aria-expanded", "true")
      view.rows[0]?.focus({ preventScroll: true })
      return
    }
    finishClose()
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
          isCurrent: () => active?.menu === menu && walletScope() === openedFor && !signal.aborted,
          onCopied: (event) => close(true, true, event),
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
          // The wallet leaves with its own exit while Add SOL arrives over it.
          close(true, true, event)
          openDeposit(event, trigger)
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
            close(true, true, event)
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
    const rows: HTMLElement[] = copy ? [copy, add, profile, logout] : [profile, logout]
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
        close(true, true, event)
      } else if (event.key === "Tab" && !phone.matches) {
        close(true)
      }
    }
    if (phone.matches) {
      if (event?.detail) menu.dataset.pointerOpen = ""
      const sheet = openSheet("Account", menu, {
        title: "",
        opener: trigger,
        onReopen: () => {
          if (closingSheet === sheet) closingSheet = undefined
          active = view
          trigger?.setAttribute("aria-expanded", "true")
        },
        onClose: () => {
          if (active?.menu === menu) {
            active = undefined
            trigger?.setAttribute("aria-expanded", "false")
          }
          if (closingSheet === sheet) closingSheet = undefined
          focusGuest?.()
          focusGuest = undefined
        },
      })
      sheet.dialog.id = "account-sheet"
      sheet.dialog.classList.add("account-sheet")
      if (event?.detail)
        sheet.dialog.addEventListener("keydown", () => delete menu.dataset.pointerOpen, {
          capture: true,
          once: true,
        })
      const view: View = { menu, rows, scope: openedFor, sheet }
      active = view
    } else {
      account.append(menu)
      active = { menu, rows, scope: openedFor }
      document.dispatchEvent(new Event("luster-header-menu"))
    }
    trigger?.setAttribute("aria-expanded", "true")
    rows[0]?.focus({ preventScroll: true })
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
        )
    },
    { signal },
  )
  document.addEventListener(
    "luster-header-menu-opening",
    (event) => {
      if (event.target === trigger) return
      if (active) close(false, !active.sheet)
      else finishClose()
    },
    { signal },
  )
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Escape" && !event.defaultPrevented && active && !active.sheet) {
        event.preventDefault()
        close(true)
      }
    },
    { signal },
  )
  document.addEventListener("luster-route", () => close(false, false), { signal })
  phone.addEventListener(
    "change",
    () => {
      close(true, false)
      trigger?.setAttribute("aria-haspopup", phone.matches ? "dialog" : "menu")
      trigger?.setAttribute("aria-controls", phone.matches ? "account-sheet" : "account-menu")
    },
    { signal },
  )
  const stop = onSession((session) => {
    const next = session.authenticated ? "member" : session.ready ? "guest" : "waiting"
    const nextScope = walletScope()
    if (next === state && nextScope === scope) return
    const restoreFocus =
      next === "guest" && (account.contains(document.activeElement) || closingSheet?.dialog.open)
    state = next
    account.setAttribute("aria-busy", String(next === "waiting"))
    scope = nextScope
    close(false, false)
    finishClose()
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
        const focus = () => button.focus({ preventScroll: true })
        if (closingSheet?.dialog.open) focusGuest = focus
        else focus()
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
            if (event.key === "ArrowDown" && !active) {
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
      close(false, false)
      finishClose()
    },
    { once: true },
  )
}
