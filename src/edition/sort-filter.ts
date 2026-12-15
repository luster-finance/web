import { h } from "../ui"
import { bindSheet } from "./sheet"

interface SortFilterOptions {
  trigger: HTMLButtonElement
  label: string
  content: HTMLElement
  applyLabel?: string | (() => string)
  clearLabel?: string
  badgeCount?: () => number
  onOpen?: () => void
  onApply?: () => void
  onClear?: () => void
  onClose?: () => void
}

export function bindSortFilter(options: SortFilterOptions) {
  const { trigger, content, label, clearLabel, applyLabel } = options
  const phone = matchMedia("(max-width: 639px)")
  const reduced = matchMedia("(prefers-reduced-motion: reduce)")
  const siteHeader = document.querySelector(".site-header")
  let listeners: AbortController | undefined
  const badge = trigger.querySelector<HTMLElement>("[data-sort-filter-count]")
  const apply = h("button", {
    className: "btn btn-primary",
    type: "button",
    hidden: applyLabel === undefined,
    onclick: () => {
      if (!motion.isOpen) return
      options.onApply?.()
      refresh()
      close()
    },
  })
  const clear = h(
    "button",
    {
      className: "btn btn-secondary",
      type: "button",
      hidden: clearLabel === undefined,
      onclick: () => {
        if (!motion.isOpen) return
        options.onClear?.()
        refresh()
      },
    },
    clearLabel,
  )
  const heading = h(
    "header",
    { className: "sort-filter-heading" },
    h("span", { className: "sort-filter-handle", ariaHidden: "true" }),
    h("h2", {}, label),
    h(
      "button",
      { type: "button", className: "sheet-close", ariaLabel: "Close", onclick: close },
      "×",
    ),
  )
  const dialog = h(
    "dialog",
    {
      className: "sheet sort-filter",
      ariaLabel: label,
      id:
        trigger.getAttribute("aria-controls") || `sort-filter-${trigger.id || crypto.randomUUID()}`,
    },
    heading,
    h("div", { className: "sort-filter-content" }, content),
    h(
      "footer",
      { className: "sort-filter-footer", hidden: !clearLabel && !applyLabel },
      clear,
      apply,
    ),
  )
  const motion = bindSheet(dialog, () => {
    listeners?.abort()
    listeners = undefined
    drag = undefined
    dialog.removeAttribute("data-dragging")
    dialog.removeAttribute("data-settling")
    dialog.style.removeProperty("--sheet-drag")
    trigger.setAttribute("aria-expanded", "false")
    options.onClose?.()
  })
  let drag:
    | { pointer: number; start: number; last: number; time: number; speed: number }
    | undefined

  function close() {
    motion.close()
  }
  function refresh() {
    if (typeof applyLabel === "function") apply.textContent = applyLabel()
    else if (applyLabel) apply.textContent = applyLabel
    if (badge) {
      const count = options.badgeCount?.() ?? 0
      badge.hidden = count === 0
      badge.textContent = String(count)
    }
  }
  function place() {
    if (phone.matches) return
    const rect = trigger.getBoundingClientRect()
    const width = document.documentElement.clientWidth
    dialog.style.setProperty("--popover-right", `${Math.max(12, width - rect.right)}px`)
    const headerBottom = siteHeader?.getBoundingClientRect().bottom ?? 0
    const anchorBottom = Math.max(rect.bottom, headerBottom)
    const below = window.innerHeight - anchorBottom
    const above = rect.top - headerBottom
    const flip = below < 420 && above > below
    dialog.style.setProperty("--popover-top", flip ? "auto" : `${anchorBottom + 8}px`)
    dialog.style.setProperty("--popover-bottom", flip ? `${innerHeight - rect.top + 8}px` : "auto")
    dialog.style.setProperty("--popover-space", `${Math.max(0, (flip ? above : below) - 20)}px`)
  }
  function open() {
    options.onOpen?.()
    refresh()
    if (!dialog.open) {
      // Keep a desktop popover interactive when its trigger is inside a modal sheet.
      const host = trigger.closest("dialog[open]") ?? document.body
      if (dialog.parentElement !== host) host.append(dialog)
      const scope = new AbortController()
      listeners = scope
      const { signal } = scope
      window.addEventListener("scroll", place, { passive: true, signal })
      window.addEventListener("resize", place, { signal })
      phone.addEventListener(
        "change",
        () => {
          if (!motion.isOpen) return
          place()
          motion.open(phone.matches, trigger)
        },
        { signal },
      )
      document.addEventListener(
        "pointerdown",
        (event) => {
          if (
            !phone.matches &&
            event.target instanceof Node &&
            !dialog.contains(event.target) &&
            !trigger.contains(event.target)
          )
            close()
        },
        { signal },
      )
      document.addEventListener(
        "keydown",
        (event) => {
          if (event.key !== "Escape" || event.defaultPrevented || phone.matches || !dialog.open)
            return
          // A desktop popover can lose focus without closing. Keep Escape in its own sheet.
          const focusedSheet =
            event.target instanceof Element ? event.target.closest("dialog[open]") : null
          if (focusedSheet && focusedSheet !== host) return
          event.preventDefault()
          close()
        },
        { capture: true, signal },
      )
    }
    place()
    if (dialog.hasAttribute("data-closing")) {
      delete dialog.dataset.settling
      dialog.style.removeProperty("--sheet-drag")
    }
    motion.open(phone.matches, trigger)
    trigger.setAttribute("aria-expanded", "true")
  }
  dialog.addEventListener("click", (event) => {
    // The modal backdrop still receives taps while the actual trigger is inert.
    if (
      event.target !== dialog ||
      !event.detail ||
      !dialog.matches(":modal[data-closing]") ||
      trigger.disabled
    )
      return
    const { left, right, top, bottom } = trigger.getBoundingClientRect()
    if (
      event.clientX >= left &&
      event.clientX < right &&
      event.clientY >= top &&
      event.clientY < bottom
    )
      open()
  })
  heading.addEventListener("pointerdown", (event) => {
    if (
      !phone.matches ||
      !motion.isOpen ||
      !event.isPrimary ||
      event.button ||
      (event.target instanceof Element && event.target.closest("button"))
    )
      return
    heading.setPointerCapture(event.pointerId)
    drag = {
      pointer: event.pointerId,
      start: event.clientY,
      last: event.clientY,
      time: event.timeStamp,
      speed: 0,
    }
    dialog.dataset.dragging = ""
    delete dialog.dataset.settling
  })
  heading.addEventListener("pointermove", (event) => {
    if (drag?.pointer !== event.pointerId) return
    drag.speed = (event.clientY - drag.last) / Math.max(1, event.timeStamp - drag.time)
    drag.last = event.clientY
    drag.time = event.timeStamp
    if (!reduced.matches)
      dialog.style.setProperty("--sheet-drag", `${Math.max(0, event.clientY - drag.start)}px`)
  })
  function endDrag(event: PointerEvent) {
    if (drag?.pointer !== event.pointerId) return
    const distance = event.clientY - drag.start
    const flick = distance > 24 && drag.speed > 0.65 && event.timeStamp - drag.time < 90
    drag = undefined
    delete dialog.dataset.dragging
    if (event.type === "pointerup" && (distance >= dialog.offsetHeight / 4 || flick)) close()
    else {
      dialog.dataset.settling = ""
      dialog.style.removeProperty("--sheet-drag")
    }
  }
  heading.addEventListener("pointerup", endDrag)
  heading.addEventListener("lostpointercapture", endDrag)
  content.addEventListener("input", refresh)
  content.addEventListener("change", refresh)
  trigger.setAttribute("aria-haspopup", "dialog")
  trigger.setAttribute("aria-controls", dialog.id)
  trigger.setAttribute("aria-expanded", "false")
  const toggle = () => {
    if (motion.isOpen) close()
    else open()
  }
  trigger.addEventListener("click", toggle)
  document.body.append(dialog)
  refresh()
  return {
    open() {
      if (!motion.isOpen) open()
    },
    refresh,
    dispose() {
      motion.dispose()
      trigger.removeEventListener("click", toggle)
      content.removeEventListener("input", refresh)
      content.removeEventListener("change", refresh)
      dialog.remove()
    },
  }
}
