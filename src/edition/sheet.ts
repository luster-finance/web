import { h } from "../ui.ts"

type Child = Parameters<typeof h>[2]
type CloseSheet = (event?: MouseEvent | KeyboardEvent, animate?: boolean) => void

export interface Sheet {
  dialog: HTMLDialogElement
  body: HTMLElement
  readonly isOpen: boolean
  close: CloseSheet
}

const modalSheets = new Set<HTMLDialogElement>()
export const topSheet = () => [...modalSheets].at(-1)

function sheetChanged(dialog: HTMLDialogElement) {
  modalSheets.delete(dialog)
  if (dialog.matches(":modal")) modalSheets.add(dialog)
  document.dispatchEvent(new Event("luster-sheet"))
}

export function bindSheet(dialog: HTMLDialogElement, onClose?: () => void) {
  const scope = new AbortController()
  const { signal } = scope
  let closing: Promise<unknown> | undefined
  let opener: HTMLElement | null
  let modal: boolean
  const finish = (restoreFocus: "opener" | "pointer" | "none") => {
    if (!dialog.open) return
    const focus = document.activeElement
    closing = undefined
    dialog.close()
    // A sheet that finishes closing under a newer one must leave the newer sheet's focus alone.
    if (focus instanceof HTMLElement && focus !== document.activeElement && !dialog.contains(focus))
      focus.focus({ preventScroll: true })
    sheetChanged(dialog)
    delete dialog.dataset.closing
    window.removeEventListener("pagehide", leave)
    if (restoreFocus !== "none" && (dialog.contains(focus) || focus === document.body)) {
      opener?.focus({ preventScroll: true })
    }
    if (
      restoreFocus === "pointer" &&
      opener === document.activeElement &&
      opener?.matches(":focus-visible")
    ) {
      // Native dialog close can restore the old ring, and focusing again is a no-op until blur.
      const pointerFocus = { preventScroll: true, focusVisible: false }
      opener.blur()
      opener.focus(pointerFocus)
      if (opener.matches(":focus-visible")) opener.blur()
    }
    onClose?.()
  }
  const leave = () => finish("none")
  const close: CloseSheet = (event, animate = true) => {
    if (!dialog.open || closing) return
    const pointer = event instanceof MouseEvent && (event.type !== "click" || event.detail > 0)
    const restoreFocus = pointer ? "pointer" : "opener"
    if (!animate) return finish(restoreFocus)
    dialog.dataset.closing = ""
    const transitions = dialog
      .getAnimations({ subtree: true })
      .filter(
        (motion) =>
          motion instanceof CSSTransition &&
          motion.effect instanceof KeyframeEffect &&
          (motion.effect.target === dialog || motion.effect.pseudoElement === "::backdrop"),
      )
    if (!transitions.length) {
      finish(restoreFocus)
      return
    }
    const pending = Promise.allSettled(transitions.map((motion) => motion.finished))
    closing = pending
    void pending.then(() => {
      if (closing === pending) finish(restoreFocus)
    })
  }
  dialog.addEventListener(
    "keydown",
    (event) => {
      if (!dialog.open || event.defaultPrevented || event.key !== "Escape") return
      event.preventDefault()
      close(event)
    },
    { signal },
  )
  dialog.addEventListener(
    "cancel",
    (event) => {
      event.preventDefault()
      close()
    },
    { signal },
  )
  let backdropDown = false
  dialog.addEventListener(
    "pointerdown",
    (event) => {
      backdropDown = event.target === dialog
    },
    { signal },
  )
  dialog.addEventListener(
    "click",
    (event) => {
      if (modal && backdropDown && event.target === dialog) close(event)
      backdropDown = false
    },
    { signal },
  )
  return {
    get isOpen() {
      return dialog.open && !closing
    },
    open(asModal = true, from = document.activeElement as HTMLElement | null) {
      if (dialog.open) {
        if (modal !== asModal) {
          const focused = document.activeElement
          dialog.close()
          modal = asModal
          if (asModal) dialog.showModal()
          else dialog.show()
          sheetChanged(dialog)
          if (focused instanceof HTMLElement && dialog.contains(focused))
            focused.focus({ preventScroll: true })
        }
        closing = undefined
        delete dialog.dataset.closing
        return
      }
      opener = from
      modal = asModal
      if (asModal) dialog.showModal()
      else dialog.show()
      sheetChanged(dialog)
      window.addEventListener("pagehide", leave)
    },
    close,
    dispose() {
      leave()
      scope.abort()
    },
  }
}

type SheetOptions = {
  title?: string | HTMLHeadingElement
  actions?: HTMLElement
  onClose?: () => void
  /** Given when the owner can take the sheet back: a press on its opener while it closes reverses the exit. */
  onReopen?: () => void
  opener?: HTMLElement | null
  entrance?: "sheet" | "media"
  fullHeight?: boolean
}

export function openSheet(label: string, content: Child, options: SheetOptions = {}): Sheet {
  const { title, actions, onClose, onReopen, opener, entrance = "sheet", fullHeight } = options
  const body = h("div", { className: "sheet-body" }, content)
  const close = h(
    "button",
    {
      type: "button",
      className: "sheet-close",
      ariaLabel: "Close",
      onclick: (event: MouseEvent) => motion.close(event),
    },
    "×",
  )
  const header =
    title === undefined
      ? undefined
      : h(
          "header",
          { className: "sheet-heading" },
          h("span", { className: "sheet-handle", ariaHidden: "true" }),
          typeof title === "string" ? (title ? h("h2", {}, title) : null) : title,
          close,
        )
  const dialog = h(
    "dialog",
    {
      className: header ? "sheet framed-sheet" : "sheet",
      ariaLabel: label,
      "data-sheet-entrance": entrance,
      "data-sheet-full": fullHeight,
    },
    header ?? close,
    body,
    actions,
  )
  actions?.classList.add("sheet-actions")
  const motion = bindSheet(dialog, () => {
    dialog.remove()
    onClose?.()
  })
  if (header)
    bindSheetDrag(
      dialog,
      header,
      matchMedia("(max-width: 639px)"),
      () => motion.isOpen,
      motion.close,
    )
  document.body.append(dialog)
  const from =
    opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
  motion.open(true, opener)
  if (onReopen)
    // The page is inert until the exit ends, so a press meant for the opener lands on the backdrop.
    dialog.addEventListener("click", (event) => {
      if (event.target !== dialog || !event.detail || !dialog.hasAttribute("data-closing")) return
      if (!from?.isConnected || !dialog.matches(":modal")) return
      const { left, right, top, bottom } = from.getBoundingClientRect()
      if (event.clientX < left || event.clientX >= right) return
      if (event.clientY < top || event.clientY >= bottom) return
      motion.open(true, from)
      onReopen()
    })
  return {
    dialog,
    body,
    get isOpen() {
      return motion.isOpen
    },
    close: motion.close,
  }
}

export function bindSheetDrag(
  dialog: HTMLDialogElement,
  heading: HTMLElement,
  phone: MediaQueryList,
  isOpen: () => boolean,
  close: (event: PointerEvent) => void,
) {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)")
  let drag:
    | { pointer: number; start: number; last: number; time: number; speed: number }
    | undefined
  heading.addEventListener("pointerdown", (event) => {
    if (
      !phone.matches ||
      !isOpen() ||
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
      dialog.style.transform = `translateY(${Math.max(0, event.clientY - drag.start)}px)`
  })
  function endDrag(event: PointerEvent) {
    if (drag?.pointer !== event.pointerId) return
    const distance = event.clientY - drag.start
    const flick = distance > 24 && drag.speed > 0.65 && event.timeStamp - drag.time < 90
    drag = undefined
    delete dialog.dataset.dragging
    // The inline offset goes in the same style change as the exit or the return, which then starts from it.
    dialog.style.removeProperty("transform")
    if (event.type === "pointerup" && (distance >= dialog.offsetHeight / 4 || flick)) close(event)
    else dialog.dataset.settling = ""
  }
  heading.addEventListener("pointerup", endDrag)
  heading.addEventListener("lostpointercapture", endDrag)
  return () => {
    drag = undefined
    delete dialog.dataset.dragging
    delete dialog.dataset.settling
    dialog.style.removeProperty("transform")
  }
}
