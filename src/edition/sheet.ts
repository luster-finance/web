import { h } from "../ui.ts"

type Child = Parameters<typeof h>[2]
type SheetFocus = "opener" | "handoff"
type CloseSheet = (event?: MouseEvent | KeyboardEvent, focus?: SheetFocus) => void

export type SheetHandoff = {
  trigger: HTMLElement
  open(event: MouseEvent): void
  onPress?(): void
  /** Handles focus after a dismissal when the original control lives inside a closed menu. */
  restoreFocus?(event?: MouseEvent | KeyboardEvent): boolean
}

export interface Sheet {
  dialog: HTMLDialogElement
  body: HTMLElement
  readonly isOpen: boolean
  close: CloseSheet
  dispose(): void
}

const modalSheets = new Set<HTMLDialogElement>()
const pendingFocus = new WeakMap<
  HTMLDialogElement,
  { opener: HTMLElement; event?: MouseEvent | KeyboardEvent }
>()
// A sheet can open long after its press, so the last press is kept. A key press on a control is a click with detail 0.
let pressedByKey = false
if (typeof window !== "undefined")
  window.addEventListener("click", (event) => (pressedByKey = event.detail === 0), true)

export const topSheet = () => [...modalSheets].at(-1)
// From one sheet to the next the page stays under one backdrop (style.css, data-shade). The leaving sheet keeps its own.
// The next sheet's waits for as long as that one is open.
const keptSheet = () => [...modalSheets].find((sheet) => sheet.dataset.shade === "kept")

function sheetChanged(dialog: HTMLDialogElement) {
  modalSheets.delete(dialog)
  if (dialog.matches(":modal")) modalSheets.add(dialog)
  document.dispatchEvent(new Event("luster-sheet"))
}

/** Resolves once this press is over and its click, if any, has been sent. */
function pressEnd({ pointerId, pointerType }: PointerEvent) {
  return new Promise<void>((resolve) => {
    const scope = new AbortController()
    const end = (event: Event) => {
      if (event.type === "blur" && event.target !== window) return
      if (event.type === "pointerdown") {
        // A second finger is not primary. A new primary press means that this one's release never arrived.
        if (!(event as PointerEvent).isPrimary) return
      } else if (
        event.type.startsWith("pointer") &&
        (event as PointerEvent).pointerId !== pointerId
      )
        return
      scope.abort()
      if (event.type !== "pointerup" || pointerType === "mouse") {
        // A mouse sends its click right after pointerup, in the same task.
        setTimeout(resolve)
        return
      }
      // A touch click can arrive in a later task. Wait up to 300 ms for it after release.
      const done = () => {
        clearTimeout(limit)
        window.removeEventListener("click", done, true)
        setTimeout(resolve)
      }
      const limit = setTimeout(done, 300)
      window.addEventListener("click", done, true)
    }
    // The release of a press that turned into a drag, a context menu or a switch to another window may never arrive.
    for (const type of [
      "pointerdown",
      "pointerup",
      "pointercancel",
      "dragstart",
      "contextmenu",
      "blur",
    ])
      window.addEventListener(type, end, { capture: true, signal: scope.signal })
  })
}

export function waitForSheetExit(
  surface: HTMLElement,
  finish: () => void,
  pressed?: () => Promise<void> | undefined,
) {
  surface.dataset.closing = ""
  const running = () =>
    surface.getAnimations({ subtree: true }).filter((motion) => {
      const effect = motion.effect
      return (
        motion instanceof CSSTransition &&
        effect instanceof KeyframeEffect &&
        (effect.target === surface || effect.pseudoElement === "::backdrop")
      )
    })
  const transitions = running()
  if (!transitions.length) {
    finish()
    return
  }
  let canceled = false
  void (async () => {
    // The next sheet may open during a press and fade the leaving sheet's backdrop back in.
    // Check the transitions again after the press so the next backdrop takes over at full opacity.
    for (let motions = transitions; motions.length; motions = running()) {
      await Promise.allSettled(motions.map((motion) => motion.finished))
      for (let press = pressed?.(); press; press = pressed?.()) await press
    }
    if (!canceled) finish()
  })()
  return () => {
    canceled = true
    delete surface.dataset.closing
  }
}

export function restoreSheetFocus(
  opener: HTMLElement | null | undefined,
  event?: MouseEvent | KeyboardEvent,
) {
  opener?.focus({ preventScroll: true })
  const pointer = event instanceof MouseEvent && (event.type !== "click" || event.detail > 0)
  if (pointer && opener === document.activeElement && opener?.matches(":focus-visible")) {
    // Native dialog close can restore the old ring, and focusing again is a no-op until blur.
    const options = { preventScroll: true, focusVisible: false }
    opener.blur()
    opener.focus(options)
    if (opener.matches(":focus-visible")) opener.blur()
  }
}

// The browser can draw a ring that no key asked for when it places focus in a sheet. A text field always shows it.
function hideRing(dialog: HTMLDialogElement) {
  const first = document.activeElement
  if (!(first instanceof HTMLElement) || !dialog.contains(first)) return
  if (!first.matches(":focus-visible") || first.matches(":read-write")) return
  const options = { preventScroll: true, focusVisible: false }
  // Focusing again is a no-op until blur.
  first.blur()
  first.focus(options)
}

export function bindSheet(
  dialog: HTMLDialogElement,
  onClose?: () => void,
  onReopen?: () => void,
  handoff?: SheetHandoff,
  fallbackFocus?: () => HTMLElement | null,
) {
  const scope = new AbortController()
  const { signal } = scope
  let stopExit: (() => void) | undefined
  let handoffPress: MouseEvent | undefined
  let opener: HTMLElement | null
  let modal: boolean
  let backdropDown: PointerEvent | undefined
  // The browser sends no click when what was pressed has left the page or moved in it, as a notice in this sheet does.
  // So a sheet that has finished closing stays, unseen, until the press that began on it is over.
  let press: Promise<void> | undefined
  const finish = (restoreFocus?: SheetFocus, event?: MouseEvent | KeyboardEvent) => {
    if (!dialog.open) return
    const focus = document.activeElement
    const canRestore = !modal || topSheet() === dialog
    const transfer = canRestore && restoreFocus === "handoff" ? handoffPress : undefined
    handoffPress = undefined
    const deferred = pendingFocus.get(dialog)
    pendingFocus.delete(dialog)
    const original = deferred?.opener ?? opener
    const returnTo = original?.isConnected ? original : (fallbackFocus?.() ?? original)
    const stop = stopExit
    stopExit = undefined
    delete dialog.dataset.shade
    dialog.close()
    stop?.()
    sheetChanged(dialog)
    delete dialog.dataset.closing
    backdropDown = undefined
    window.removeEventListener("pagehide", leave)
    if (
      canRestore &&
      restoreFocus &&
      !transfer &&
      (dialog.contains(focus) || focus === document.body || returnTo === document.activeElement)
    ) {
      const previous = topSheet()
      const input = deferred ? deferred.event : event
      // A quickly dismissed handoff may expose the old sheet while it is still exiting.
      if (returnTo && previous?.hasAttribute("data-closing") && !previous.contains(returnTo))
        pendingFocus.set(previous, { opener: returnTo, event: input })
      else if (previous || restoreFocus === "opener" || !handoff?.restoreFocus?.(input)) {
        // WebKit can keep the page inert after closing a modal while a stylesheet is loading.
        if (modal && returnTo !== document.activeElement) void returnTo?.getClientRects()
        restoreSheetFocus(returnTo, input)
      }
    }
    onClose?.()
    if (handoff && transfer && handoff.trigger.isConnected && !handoff.trigger.matches(":disabled"))
      handoff.open(transfer)
  }
  const leave = () => finish()
  const close: CloseSheet = (event, focus = "handoff") => {
    if (!dialog.open || stopExit) return
    if (dialog.hasAttribute("data-dragging")) {
      void getComputedStyle(dialog).transform
      dialog.style.removeProperty("transform")
      delete dialog.dataset.dragging
    }
    const kept = dialog.dataset.shade === "waiting" && keptSheet()
    if (kept) {
      // Dismissed before the last sheet has left: this backdrop replaces that one at full strength, then fades.
      kept.dataset.shade = "gone"
      void getComputedStyle(dialog, "::backdrop").opacity
    }
    delete dialog.dataset.shade
    stopExit = waitForSheetExit(
      dialog,
      () => finish(focus, event),
      () => press,
    )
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
  dialog.addEventListener(
    "pointerdown",
    (event) => {
      backdropDown = event.target === dialog ? event : undefined
      if (!event.isPrimary || event.button) return
      const current = pressEnd(event).then(() => {
        if (press === current) press = undefined
      })
      press = current
    },
    { signal },
  )
  dialog.addEventListener(
    "click",
    (event) => {
      // The press on the backdrop that this click ends.
      const down = modal && event.target === dialog ? backdropDown : undefined
      backdropDown = undefined
      if (stopExit) {
        // Notices sit inside the open sheet, but Retry and Close on them do not belong to the sheet that is leaving.
        if (event.target instanceof Element && event.target.closest(".operation-toast")) return
        if (!down) {
          event.preventDefault()
          event.stopImmediatePropagation()
          return
        }
        const trigger = handoff?.trigger ?? opener
        if (topSheet() !== dialog || !trigger?.isConnected || trigger.matches(":disabled")) return
        const { left, right, top, bottom } = trigger.getBoundingClientRect()
        const over = ({ clientX: x, clientY: y }: MouseEvent) =>
          x >= left && x < right && y >= top && y < bottom
        if (over(down) && over(event)) {
          if (handoff) {
            if (!handoffPress) {
              handoffPress = event
              handoff.onPress?.()
            }
          } else if (onReopen) onReopen()
          else open(modal, opener)
        }
      } else if (down) close(event)
    },
    { capture: true, signal },
  )
  dialog.addEventListener(
    "submit",
    (event) => {
      if (!stopExit) return
      event.preventDefault()
      event.stopImmediatePropagation()
    },
    { capture: true, signal },
  )
  function open(asModal = true, from = document.activeElement as HTMLElement | null) {
    if (signal.aborted) return
    stopExit?.()
    stopExit = undefined
    handoffPress = undefined
    pendingFocus.delete(dialog)
    backdropDown = undefined
    delete dialog.dataset.shade
    if (dialog.open) {
      if (modal !== asModal) {
        const focused = document.activeElement
        const ring = focused?.matches(":focus-visible")
        dialog.close()
        modal = asModal
        if (asModal) dialog.showModal()
        else dialog.show()
        sheetChanged(dialog)
        if (focused instanceof HTMLElement && dialog.contains(focused))
          focused.focus({ preventScroll: true })
        if (!ring) hideRing(dialog)
      }
      return
    }
    opener = from
    modal = asModal
    const leaving = asModal ? topSheet() : undefined
    if (leaving?.hasAttribute("data-closing")) {
      leaving.dataset.shade = "kept"
      dialog.dataset.shade = "waiting"
    }
    if (asModal) dialog.showModal()
    else dialog.show()
    if (!pressedByKey) hideRing(dialog)
    sheetChanged(dialog)
    window.addEventListener("pagehide", leave)
  }
  return {
    get isOpen() {
      return dialog.open && !stopExit
    },
    open,
    close,
    dispose() {
      scope.abort()
      leave()
    },
  }
}

type SheetOptions = {
  title?: string | HTMLHeadingElement
  actions?: HTMLElement
  onClose?: () => void
  opener?: HTMLElement | null
  fallbackFocus?: () => HTMLElement | null
  handoff?: SheetHandoff
  entrance?: "sheet" | "media"
  fullHeight?: boolean
}

export function openSheet(label: string, content: Child, options: SheetOptions = {}): Sheet {
  const {
    title,
    actions,
    onClose,
    opener,
    fallbackFocus,
    handoff,
    entrance = "sheet",
    fullHeight,
  } = options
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
  const motion = bindSheet(
    dialog,
    () => {
      motion.dispose()
      dialog.remove()
      onClose?.()
    },
    () => {
      resetDrag?.()
      motion.open()
    },
    handoff,
    fallbackFocus,
  )
  const resetDrag = header
    ? bindSheetDrag(
        dialog,
        header,
        matchMedia("(max-width: 639px)"),
        () => motion.isOpen,
        motion.close,
      )
    : undefined
  document.body.append(dialog)
  motion.open(true, opener)
  return {
    dialog,
    body,
    get isOpen() {
      return motion.isOpen
    },
    close: motion.close,
    dispose: () => motion.dispose(),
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
    | { pointer: number; start: number; offset: number; last: number; time: number; speed: number }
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
    const transform = getComputedStyle(dialog).transform
    const offset = transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m42
    drag = {
      pointer: event.pointerId,
      start: event.clientY,
      offset,
      last: event.clientY,
      time: event.timeStamp,
      speed: 0,
    }
    dialog.dataset.dragging = ""
    delete dialog.dataset.settling
    if (!reduced.matches) dialog.style.transform = `translateY(${offset}px)`
  })
  heading.addEventListener("pointermove", (event) => {
    if (drag?.pointer !== event.pointerId || !isOpen()) return
    drag.speed = (event.clientY - drag.last) / Math.max(1, event.timeStamp - drag.time)
    drag.last = event.clientY
    drag.time = event.timeStamp
    if (!reduced.matches) {
      const offset = Math.max(0, drag.offset + event.clientY - drag.start)
      dialog.style.transform = `translateY(${offset}px)`
    }
  })
  function endDrag(event: PointerEvent) {
    if (drag?.pointer !== event.pointerId) return
    const distance = event.clientY - drag.start
    const flick = distance > 24 && drag.speed > 0.65 && event.timeStamp - drag.time < 90
    drag = undefined
    if (!isOpen()) return
    if (event.type === "pointerup" && (distance >= dialog.offsetHeight / 4 || flick)) {
      close(event)
      return
    }
    // Start the transition from the last painted drag offset.
    if (dialog.style.transform) {
      void getComputedStyle(dialog).transform
      dialog.style.removeProperty("transform")
    }
    delete dialog.dataset.dragging
    dialog.dataset.settling = ""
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
