import { message as translate } from "./i18n/messages"
import type { Locale } from "./i18n/preferences"
import { h } from "./ui"

const messages = {
  login: "Couldn’t sign in.",
  logout: "Couldn’t sign out.",
  quote: "Couldn’t get a quote.",
  payment: "Payment didn’t go through.",
  draw: "Couldn’t complete the draw.",
  unconfirmed: "We couldn’t confirm the result. Check Profile.",
  unconfirmedPayment: "We couldn’t confirm the payment. Check payment status.",
} as const

type Failure = keyof typeof messages
let removeNotice: (() => void) | undefined

export function showOperationFailure(failure: Failure, retry?: () => void, tryAgain = false) {
  const home = document.getElementById("operation-notices") ?? undefined
  if (!home) return
  const shell: HTMLElement = home
  removeNotice?.()
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const lifetime = new AbortController()
  const { signal } = lifetime
  const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg")
  icon.setAttribute("viewBox", "0 0 24 24")
  icon.setAttribute("aria-hidden", "true")
  icon.innerHTML = '<circle cx="12" cy="12" r="9"/><path d="M12 8v5m0 3h.01"/>'
  const message = h("span", { role: "alert", ariaAtomic: "true" })
  const closeButton = h(
    "button",
    { type: "button", className: "operation-close", ariaLabel: "Close", onclick: dismiss },
    h("span", { ariaHidden: "true" }, "×"),
  )
  if (failure === "unconfirmed" || failure === "unconfirmedPayment") retry = undefined
  const retryAction = retry
  const retryButton = retryAction
    ? h("button", {
        type: "button",
        className: "operation-retry",
        onclick: () => {
          remove()
          retryAction()
        },
      })
    : null
  const toast = h(
    "div",
    { className: "operation-toast", popover: "manual" },
    icon,
    message,
    retryButton,
    closeButton,
  )
  let remaining = retry ? 8000 : 6000
  let started = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let removal: ReturnType<typeof setTimeout> | undefined

  function localizeRetry() {
    if (!retryButton) return
    const lang = document.documentElement.lang as Locale
    retryButton.textContent = lang === "en" ? "Retry" : translate("Try once more", lang)
  }

  function remove() {
    if (toast.contains(document.activeElement) && opener?.isConnected)
      opener.focus({ preventScroll: true })
    lifetime.abort()
    clearTimeout(timer)
    clearTimeout(removal)
    toast.remove()
    if (removeNotice === remove) removeNotice = undefined
  }
  function dismiss() {
    clearTimeout(timer)
    toast.dataset.closing = ""
    removal ??= setTimeout(remove, 150)
  }
  function syncTimer() {
    if (toast.hasAttribute("data-closing")) return
    if (toast.matches(":hover, :focus-within")) {
      if (timer !== undefined) remaining -= performance.now() - started
      clearTimeout(timer)
      timer = undefined
    } else if (timer === undefined) {
      started = performance.now()
      timer = setTimeout(dismiss, Math.max(0, remaining))
    }
  }
  function position() {
    const dialog = [
      ...document.querySelectorAll<HTMLDialogElement>("dialog.sheet:modal:not([data-closing])"),
    ].at(-1)
    const host = dialog ?? shell
    if (toast.parentElement !== host) host.append(toast)
    if (!toast.matches(":popover-open")) toast.showPopover()
    const top = dialog?.getBoundingClientRect().top
    if (top !== undefined && top < 84)
      toast.style.setProperty("--notice-top", `${Math.max(0, top) + 58}px`)
    else toast.style.removeProperty("--notice-top")
  }
  removeNotice = remove
  position()
  localizeRetry()
  message.append(
    h("span", {}, messages[failure]),
    tryAgain && !retry ? h("span", {}, " ", "Try again.") : "",
  )
  for (const event of ["pointerenter", "pointerleave", "focusin", "focusout"])
    toast.addEventListener(event, () => queueMicrotask(syncTimer), { signal })
  document.addEventListener("luster-sheet", position, { signal })
  document.addEventListener("luster-display", localizeRetry, { signal })
  document.addEventListener(
    "transitionend",
    (event) => {
      if (event.target instanceof HTMLDialogElement) position()
    },
    { signal },
  )
  window.addEventListener("resize", position, { signal })
  syncTimer()
}
