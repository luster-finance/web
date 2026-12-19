import { topSheet } from "./edition/sheet"
import { setText, translateDynamic } from "./i18n/browser"
import { message } from "./i18n/messages"
import type { Locale } from "./i18n/preferences"
import { h } from "./ui"

type Toast = {
  kind: "success" | "info" | "error"
  title: string
  detail?: string
  action?: { label: string; run: () => void }
}

type Entry = {
  element: HTMLElement
  motion: HTMLElement
  syncTimer: () => void
}

const entries: Entry[] = []
let stack: HTMLElement | undefined

function position() {
  if (!stack || !entries.length) return
  const sheet = topSheet()
  const host = sheet ?? document.getElementById("operation-notices")
  if (!host || stack.parentElement === host) return
  const focused = stack.contains(document.activeElement) ? document.activeElement : null
  host.append(stack)
  if (sheet) {
    stack.popover = "manual"
    stack.showPopover()
  } else {
    stack.popover = null
  }
  if (focused instanceof HTMLElement) focused.focus({ preventScroll: true })
}

function layout() {
  if (!stack) return
  if (!entries.length) {
    stack.remove()
    stack = undefined
    document.removeEventListener("luster-sheet", position)
    return
  }
  position()
  const visible = entries.slice(0, 3)
  const tops = new Map(
    visible
      .filter(({ element }) => element.isConnected)
      .map(({ element }) => [element, element.getBoundingClientRect().top] as const),
  )
  const parked = entries.slice(3)
  const focusWasParked = parked.some(({ element }) => element.contains(document.activeElement))
  for (const { element } of parked) element.remove()
  let child = stack.firstElementChild
  for (const { element, motion } of visible) {
    if (!element.isConnected) translateDynamic(element, document.documentElement.lang as Locale)
    if (child !== element) stack.insertBefore(element, child)
    child = element.nextElementSibling
    const top = tops.get(element)
    if (top === undefined || matchMedia("(prefers-reduced-motion: reduce)").matches) continue
    const previous = element.getAnimations().find((animation) => animation.id === "toast-stack")
    previous?.cancel()
    const delta = top - element.getBoundingClientRect().top
    if (delta) {
      const animation = element.animate([{ translate: `0 ${delta}px` }, { translate: "0 0" }], {
        duration: 200,
        easing: getComputedStyle(motion).getPropertyValue("--ease-out").trim(),
      })
      animation.id = "toast-stack"
    }
  }
  if (focusWasParked)
    visible.at(-1)?.element.querySelector<HTMLButtonElement>(".operation-close")?.focus({
      preventScroll: true,
    })
  for (const entry of entries) entry.syncTimer()
}

const iconPaths = {
  success: '<path d="m8 12 2.5 2.5L16 9"/>',
  error: '<path d="M12 8v5m0 3h.01"/>',
  info: '<path d="M12 16v-5m0-3h.01"/>',
}

export function showToast({ kind, title, detail, action }: Toast) {
  const home = document.getElementById("operation-notices")
  if (!home) return
  if (!stack) {
    stack = h("div", { className: "toast-stack" })
    document.addEventListener("luster-sheet", position)
  }
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg")
  icon.setAttribute("viewBox", "0 0 24 24")
  icon.setAttribute("aria-hidden", "true")
  icon.innerHTML = '<circle cx="12" cy="12" r="9"/>' + iconPaths[kind]
  const feedback = h("div", {
    className: "toast-content",
    role: kind === "error" ? "alert" : "status",
    ariaAtomic: "true",
  })
  const close = h(
    "button",
    { type: "button", className: "operation-close", ariaLabel: "Close", onclick: dismiss },
    h("span", { ariaHidden: "true" }, "×"),
  )
  const button =
    action &&
    h(
      "button",
      {
        type: "button",
        className: "operation-retry",
        onclick: () => {
          remove()
          action.run()
        },
      },
      action.label,
    )
  const motion = h("div", { className: "toast-card" }, icon, feedback, button, close)
  const element = h("div", { className: "operation-toast", dataset: { kind } }, motion)
  const entry: Entry = { element, motion, syncTimer }
  const lang = document.documentElement.lang as Locale
  const text = message(title, lang) + (detail === undefined ? "" : message(detail, lang))
  const length = Array.from(new Intl.Segmenter(lang).segment(text)).length
  let remaining = Math.min(8000, 4000 + length * 60)
  let started = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  function remove() {
    const index = entries.indexOf(entry)
    if (index < 0) return
    if (element.contains(document.activeElement) && opener?.isConnected)
      opener.focus({ preventScroll: true })
    clearTimeout(timer)
    entries.splice(index, 1)
    element.remove()
    layout()
  }

  function dismiss() {
    if (element.hasAttribute("data-closing")) return
    clearTimeout(timer)
    timer = undefined
    element.dataset.closing = ""
    setTimeout(remove, 150)
  }

  function syncTimer() {
    if (kind === "error" || element.hasAttribute("data-closing")) return
    if (!element.isConnected || element.matches(":hover, :focus-within")) {
      if (timer !== undefined) {
        remaining -= performance.now() - started
        clearTimeout(timer)
        timer = undefined
      }
    } else if (timer === undefined) {
      started = performance.now()
      timer = setTimeout(dismiss, Math.max(0, remaining))
    }
  }

  for (const event of ["pointerenter", "pointerleave", "focusin", "focusout"])
    element.addEventListener(event, () => queueMicrotask(syncTimer))
  element.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return
    event.preventDefault()
    event.stopPropagation()
    dismiss()
  })
  entries.unshift(entry)
  layout()
  const heading = h("span", { className: "toast-title", title })
  const description = detail === undefined ? null : h("span", { className: "toast-detail" }, detail)
  setText(heading, title)
  feedback.append(heading)
  if (description) feedback.append(description)
}
