import { openDeposit, readBalance, solBalance, walletBalance } from "./edition/deposit"
import { openSheet, type Sheet } from "./edition/sheet"
import { setText } from "./i18n/browser"
import { message } from "./i18n/messages"
import type { Locale } from "./i18n/preferences"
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

const chevron = () => lineIcon(16, "m4.5 6 3.5 3.5L11.5 6")
const wallet = () =>
  lineIcon(
    24,
    "M20 8V6a2 2 0 0 0-2-2H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v3h-4a2 2 0 0 0 0 4h4v3a1 1 0 0 1-1 1H5a2 2 0 0 1-2-2V6m18 6v4",
  )

export function mountAccountMenu(account: Element, mobileSlot: Element, signal: AbortSignal) {
  const phone = matchMedia("(max-width: 639px)")
  let trigger: HTMLButtonElement | undefined
  let active: { menu: HTMLElement; sheet?: Sheet } | undefined
  let closing: HTMLElement | undefined
  let closeTimer: ReturnType<typeof setTimeout> | undefined
  let copyTimer: ReturnType<typeof setTimeout> | undefined
  let copied = false
  let scope: ReturnType<typeof walletScope>
  let state: "waiting" | "guest" | "member" | undefined
  const check = h("span", { className: "copy-check", ariaHidden: "true" }, "✓")
  const arrow = chevron()
  const copyStatus = h("span", { className: "sr-only", role: "status" })
  const badgeAddress = () =>
    scope &&
    (phone.matches
      ? scope.address.slice(0, 3) + "…" + scope.address.slice(-3)
      : short(scope.address))

  const accountLabel = () =>
    message("Account menu, {address}", document.documentElement.lang as Locale).replace(
      "{address}",
      badgeAddress() ?? message("Signed in", document.documentElement.lang as Locale),
    )
  const refreshLabel = () => trigger?.setAttribute("aria-label", accountLabel())
  const showCopied = (value: boolean) => {
    copied = value
    const icon = active?.menu.querySelector(".account-copy-icon")
    if (icon) {
      icon.className = "account-copy-icon " + (value ? "copy-check" : "copy-icon")
      icon.textContent = value ? "✓" : ""
    }
    if (trigger) (value ? arrow : check).replaceWith(value ? check : arrow)
  }
  const finishClose = () => {
    clearTimeout(closeTimer)
    closing?.remove()
    closing = undefined
  }
  const close = (focus = false, animate = true) => {
    const view = active
    if (!view) return
    active = undefined
    trigger?.setAttribute("aria-expanded", "false")
    if (view.sheet) view.sheet.close()
    else {
      finishClose()
      if (animate) {
        closing = view.menu
        closing.inert = true
        closing.dataset.closing = ""
        closeTimer = setTimeout(finishClose, 120)
      } else view.menu.remove()
    }
    if (focus) trigger?.focus({ preventScroll: true })
  }
  const requestSignOut = () => {
    close(true)
    document.getElementById("menu-toggle")?.setAttribute("aria-expanded", "false")
    void signOut().catch(() => {})
  }

  const open = (event?: MouseEvent) => {
    if (active) return close(true)
    finishClose()
    const address = scope?.address
    const openedFor = scope
    const balance = h(
      "span",
      { className: "data account-balance", ariaLive: "polite" },
      solBalance(walletBalance()),
    )
    const item = (text: string, onclick: (event: MouseEvent) => void, icon?: HTMLElement) =>
      h("button", { role: "menuitem", type: "button", tabIndex: -1, onclick }, text, icon)
    const copy = item(
      "Copy address",
      () => {
        if (!address) return
        if (!navigator.clipboard) return setText(copyStatus, "Copy failed")
        void navigator.clipboard.writeText(address).then(
          () => {
            if (walletScope() !== openedFor || signal.aborted) return
            setText(copyStatus, "Copied")
            showCopied(true)
            if (active?.menu === menu) close(true)
            clearTimeout(copyTimer)
            copyTimer = setTimeout(() => {
              showCopied(false)
              setText(copyStatus, "")
            }, 1500)
          },
          () => setText(copyStatus, "Copy failed"),
        )
      },
      h(
        "span",
        {
          className: "account-copy-icon " + (copied ? "copy-check" : "copy-icon"),
          ariaHidden: "true",
        },
        copied ? "✓" : "",
      ),
    )
    const funds = h(
      "div",
      { role: "menuitem", tabIndex: -1, ariaDisabled: "true" },
      "Balance",
      balance,
    )
    const add = item("Add SOL", (event) => {
      close(true, false)
      openDeposit(event, trigger)
    })
    const logout = item("Sign out", requestSignOut)
    const rows = address ? [copy, funds, add, logout] : [logout]
    const menu = h(
      "div",
      { id: "account-menu", className: "account-menu", role: "menu" },
      address ? [copy, funds, add, h("hr", { role: "separator" })] : null,
      logout,
    )
    menu.setAttribute("aria-label", accountLabel())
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
        close(true)
      } else if (event.key === "Tab" && !phone.matches) {
        close(true)
      }
    }
    if (phone.matches) {
      if (event?.detail) menu.dataset.pointerOpen = ""
      trigger?.focus({ preventScroll: true })
      const sheet = openSheet(accountLabel(), menu, () => {
        if (active?.menu === menu) close(true)
      })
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
    "pointerdown",
    (event) => {
      if (
        active &&
        !active.sheet &&
        event.target instanceof Node &&
        !account.contains(event.target)
      )
        close()
    },
    { signal },
  )
  document.addEventListener("luster-display", refreshLabel, { signal })
  document.addEventListener("luster-route", () => close(false, false), { signal })
  phone.addEventListener(
    "change",
    () => {
      close(true, false)
      const text = trigger?.querySelector(".data")
      if (text) setText(text, badgeAddress() ?? "Signed in")
      refreshLabel()
    },
    { signal },
  )
  const stop = onSession((session) => {
    const next = session.authenticated ? "member" : session.ready ? "guest" : "waiting"
    const nextScope = walletScope()
    if (next === state && nextScope === scope) return
    const restoreFocus = next === "guest" && account.contains(document.activeElement)
    state = next
    account.setAttribute("aria-busy", String(next === "waiting"))
    scope = nextScope
    close(false, false)
    finishClose()
    clearTimeout(copyTimer)
    copied = false
    setText(copyStatus, "")
    trigger = undefined
    mobileSlot.replaceChildren()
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
      account.replaceChildren(button, copyStatus)
      if (restoreFocus) button.focus({ preventScroll: true })
    } else {
      trigger = h(
        "button",
        {
          type: "button",
          className: "btn btn-secondary account-trigger",
          ariaHaspopup: "menu",
          ariaExpanded: "false",
          ariaControls: "account-menu",
          onclick: open,
          onkeydown: (event: KeyboardEvent) => {
            if (event.key === "ArrowDown" && !active) {
              event.preventDefault()
              open()
            }
          },
        },
        wallet(),
        h(
          "span",
          {
            className: scope ? "data" : "data account-pending",
          },
          badgeAddress() ?? "Signed in",
        ),
        arrow,
      )
      refreshLabel()
      account.replaceChildren(trigger, copyStatus)
      mobileSlot.append(
        h(
          "div",
          { className: "hamburger-account" },
          h("span", { className: "data" }, scope ? short(scope.address) : "Signed in"),
          h("button", { type: "button", onclick: requestSignOut }, "Sign out"),
        ),
      )
    }
  })
  signal.addEventListener(
    "abort",
    () => {
      stop()
      close(false, false)
      finishClose()
      clearTimeout(copyTimer)
    },
    { once: true },
  )
}
