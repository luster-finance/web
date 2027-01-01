import { topSheet } from "./edition/sheet"
import { setText, textNode, translateDynamic } from "./i18n/browser"
import { message } from "./i18n/messages"
import type { Locale } from "./i18n/preferences"
import { focusMenuRow, menuRows } from "./site-menu"
import { h } from "./ui"

export type ToastVisibility = "visible" | "waiting" | "dismissed"

type Toast = {
  kind: "success" | "info" | "error"
  title: string
  wrapTitle?: boolean
  detail?: string
  action?: { label: string; run: () => void }
  /** A line of its own below the detail. */
  link?: HTMLAnchorElement
  /** Waits to be closed, as every error does. */
  stays?: boolean
  onVisibility?: (visibility: ToastVisibility) => void
  /** Lets the caller update the visible detail without announcing the notice again. */
  onDetail?: (update: (detail: string, keepPhrases?: boolean) => void) => void
}

type Entry = {
  element: HTMLElement
  motion: HTMLElement
  syncTimer: () => void
  syncVisibility: () => void
}

const entries: Entry[] = []
const headerMenu = () => document.querySelector<HTMLElement>(".site-menu-panel[data-open]")
const phone = () => matchMedia("(max-width: 639px)").matches
let stack: HTMLElement | undefined
let layoutEvents: AbortController | undefined
let observer: ResizeObserver | undefined
let observed: Element | null = null

function position(stack: HTMLElement, sheet: HTMLDialogElement | undefined) {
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

function sheetSpace(stack: HTMLElement, sheet: HTMLDialogElement) {
  const bounds = sheet.getBoundingClientRect()
  const left = stack.offsetLeft
  const right = left + stack.offsetWidth
  const sheetLeft = Math.min(bounds.left, sheet.offsetLeft)
  const sheetRight = Math.max(bounds.right, sheet.offsetLeft + sheet.offsetWidth)
  const viewport = document.documentElement.clientWidth
  // Sort & filter has its own phone-only drawer breakpoint.
  const bottomSheet = sheet.matches(".sort-filter")
    ? phone()
    : matchMedia("(max-width: 767px)").matches
  if (!bottomSheet && !sheet.matches(".sort-filter")) {
    const shift = Math.max(0, sheetRight + 16 - left)
    const fits = right + shift <= viewport - 16
    return { shift: fits ? shift : 0, limit: fits ? undefined : 0 }
  }
  if (right <= sheetLeft || left >= sheetRight) return { shift: 0 }
  // Cover the sheet's settled position while it animates or is being dragged.
  return {
    shift: 0,
    limit: Math.min(bounds.top, sheet.offsetTop),
    end: bottomSheet ? Infinity : Math.max(bounds.bottom, sheet.offsetTop + sheet.offsetHeight),
  }
}

/** Notices go below the open menu, down to the phone's tab bar or the end of the screen. */
function menuSpace(stack: HTMLElement, menu: HTMLElement) {
  const header = menu.offsetParent?.getBoundingClientRect().top ?? 0
  const gap = phone() ? 8 : 12
  const tabs = document.getElementById("main-navigation")
  const end =
    tabs && getComputedStyle(tabs).position === "fixed"
      ? tabs.getBoundingClientRect().top
      : document.documentElement.clientHeight
  return {
    down: Math.max(0, header + menu.offsetTop + menu.offsetHeight + gap - stack.offsetTop),
    limit: end - gap,
  }
}

function layout() {
  if (!stack) return
  if (!entries.length) {
    stack.remove()
    stack = undefined
    layoutEvents?.abort()
    observer?.disconnect()
    observed = null
    return
  }
  const sheet = topSheet()
  const menu = sheet ? null : headerMenu()
  const target = sheet ?? menu
  if (target !== observed) {
    observer?.disconnect()
    if (target) observer?.observe(target)
    observed = target
  }
  const focused = document.activeElement
  position(stack, sheet)
  const top = stack.offsetTop
  const space = sheet && sheetSpace(stack, sheet)
  const below = menu && menuSpace(stack, menu)
  const down = below?.down ?? 0
  stack.toggleAttribute("data-header-menu", !!menu)
  stack.toggleAttribute("data-sheet-offset", !!space?.shift)
  stack.style.setProperty("--toast-x", `${space?.shift ?? 0}px`)
  stack.style.setProperty("--toast-y", `${down}px`)
  const candidates = entries.slice(0, 3)
  const tops = new Map(
    candidates
      .filter(({ element }) => element.isConnected)
      .map(({ element }) => [element, element.getBoundingClientRect().top] as const),
  )
  for (const { element } of entries.slice(3)) element.remove()
  let child = stack.firstElementChild
  for (const { element } of candidates) {
    if (!element.isConnected) translateDynamic(element, document.documentElement.lang as Locale)
    if (child !== element) stack.insertBefore(element, child)
    child = element.nextElementSibling
  }
  const limit = below?.limit ?? space?.limit
  const overflow =
    limit === undefined
      ? -1
      : candidates.findIndex(({ element }) => {
          const start = top + down + element.offsetTop
          return start < (space?.end ?? Infinity) && start + element.offsetHeight > limit
        })
  const visible = overflow === -1 ? candidates : candidates.slice(0, overflow)
  const parked = entries.slice(visible.length)
  for (const { element } of parked) element.remove()
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches
  for (const { element, motion } of visible) {
    const top = tops.get(element)
    if (top === undefined || reduced || space?.limit !== undefined) continue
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
  if (parked.some(({ element }) => element.contains(focused))) {
    const next =
      visible.at(-1)?.element.querySelector<HTMLButtonElement>(".operation-close") ??
      sheet?.querySelector<HTMLButtonElement>(
        ":scope > .sheet-close, :scope > .sheet-heading .sheet-close",
      )
    if (next) next.focus({ preventScroll: true })
    else if (menu) focusMenuRow(menu, menuRows(menu)[0])
  }
  for (const entry of entries) {
    entry.syncTimer()
    entry.syncVisibility()
  }
}

const iconPaths = {
  success: '<path d="m8 12 2.5 2.5L16 9"/>',
  error: '<path d="M12 8v5m0 3h.01"/>',
  info: '<path d="M12 16v-5m0-3h.01"/>',
}

export function showToast({
  kind,
  title,
  wrapTitle,
  detail,
  action,
  link,
  stays = kind === "error",
  onVisibility,
  onDetail,
}: Toast) {
  const home = document.getElementById("operation-notices")
  if (!home) return
  if (!stack) {
    stack = h("div", { className: "toast-stack" })
    layoutEvents = new AbortController()
    const { signal } = layoutEvents
    observer = new ResizeObserver(layout)
    for (const event of ["luster-sheet", "luster-header-menu", "luster-display"])
      document.addEventListener(event, layout, { signal })
    window.addEventListener("resize", layout, { signal })
    window.visualViewport?.addEventListener("resize", layout, { signal })
  }
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const icon = noticeIcon(kind)
  const live = { role: kind === "error" ? "alert" : "status", ariaAtomic: "true" }
  const feedback = h("div", { className: "toast-content", ...(!onDetail && live) })
  const announcement = onDetail && h("div", { className: "sr-only", ...live })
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
  const motion = h("div", { className: "toast-card" }, icon, feedback, announcement, button, close)
  const element = h("div", { className: "operation-toast", dataset: { kind } }, motion)
  const entry: Entry = { element, motion, syncTimer, syncVisibility }
  const lang = document.documentElement.lang as Locale
  const text = message(title, lang) + (detail === undefined ? "" : message(detail, lang))
  const length = Array.from(new Intl.Segmenter(lang).segment(text)).length
  let remaining = Math.min(8000, 4000 + length * 60)
  let started = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let visibility: ToastVisibility | undefined
  let ready = false

  function syncVisibility() {
    if (!ready || !onVisibility || visibility === "dismissed") return
    const next = element.isConnected ? "visible" : "waiting"
    if (next === visibility) return
    visibility = next
    onVisibility(next)
  }

  /** Said once, as the notice starts to leave, so a press during its fade is already answered by a new one. */
  function tellDismissed() {
    if (visibility === "dismissed") return
    visibility = "dismissed"
    onVisibility?.(visibility)
  }

  function remove() {
    const index = entries.indexOf(entry)
    if (index < 0) return
    if (element.contains(document.activeElement) && opener?.isConnected)
      opener.focus({ preventScroll: true })
    clearTimeout(timer)
    entries.splice(index, 1)
    element.remove()
    tellDismissed()
    layout()
  }

  function dismiss() {
    if (element.hasAttribute("data-closing")) return
    clearTimeout(timer)
    timer = undefined
    element.dataset.closing = ""
    setTimeout(remove, 150)
    tellDismissed()
  }

  function syncTimer() {
    if (stays || element.hasAttribute("data-closing")) return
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
    if (event.key !== "Escape" || headerMenu()) return
    event.preventDefault()
    event.stopPropagation()
    dismiss()
  })
  entries.unshift(entry)
  layout()
  const heading = h("span", { className: "toast-title", title })
  if (wrapTitle) heading.dataset.wrap = ""
  const description = detail === undefined ? null : h("span", { className: "toast-detail" }, detail)
  setText(heading, title)
  feedback.append(heading)
  if (description) feedback.append(description)
  if (link) feedback.append(link)
  if (announcement) {
    announcement.append(textNode(title))
    if (description && detail !== undefined) {
      announcement.append(" ", textNode(detail))
      onDetail?.((value, keepPhrases = false) => {
        setText(description, value)
        description.toggleAttribute("data-keep-phrases", keepPhrases)
      })
    }
  }
  ready = true
  if (topSheet() || headerMenu()) layout()
  else syncVisibility()
  return remove
}

export function noticeIcon(kind: Toast["kind"]) {
  const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg")
  icon.setAttribute("viewBox", "0 0 24 24")
  icon.setAttribute("aria-hidden", "true")
  icon.innerHTML = '<circle cx="12" cy="12" r="9"/>' + iconPaths[kind]
  return icon
}
