import { h } from "../ui.ts"

type Child = Parameters<typeof h>[2]
export interface Sheet {
  dialog: HTMLDialogElement
  body: HTMLElement
  readonly isOpen: boolean
  close(): void
}

export function bindSheet(dialog: HTMLDialogElement, onClose?: () => void) {
  const scope = new AbortController()
  const { signal } = scope
  let closing: Promise<unknown> | undefined
  let opener: HTMLElement | null
  let modal: boolean
  const finish = (restoreFocus = true) => {
    if (!dialog.open) return
    const focus = document.activeElement
    closing = undefined
    dialog.close()
    document.dispatchEvent(new Event("luster-sheet"))
    delete dialog.dataset.closing
    window.removeEventListener("pagehide", leave)
    if (restoreFocus && (dialog.contains(focus) || focus === document.body))
      opener?.focus({ preventScroll: true })
    onClose?.()
  }
  const leave = () => finish(false)
  const close = () => {
    if (!dialog.open || closing) return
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
      finish()
      return
    }
    const pending = Promise.allSettled(transitions.map((motion) => motion.finished))
    closing = pending
    void pending.then(() => {
      if (closing === pending) finish()
    })
  }
  dialog.addEventListener(
    "keydown",
    (event) => {
      if (!dialog.open || event.defaultPrevented || event.key !== "Escape") return
      event.preventDefault()
      close()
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
      if (modal && backdropDown && event.target === dialog) close()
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
          document.dispatchEvent(new Event("luster-sheet"))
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
      document.dispatchEvent(new Event("luster-sheet"))
      window.addEventListener("pagehide", leave)
    },
    close,
    dispose() {
      leave()
      scope.abort()
    },
  }
}

export function openSheet(
  label: string,
  content: Child,
  onClose?: () => void,
  opener?: HTMLElement,
  entrance: "sheet" | "media" = "sheet",
): Sheet {
  const body = h("div", { className: "sheet-body" }, content)
  const dialog = h(
    "dialog",
    { className: "sheet", ariaLabel: label, "data-sheet-entrance": entrance },
    h(
      "button",
      {
        type: "button",
        className: "sheet-close",
        ariaLabel: "Close",
        onclick: () => motion.close(),
      },
      "×",
    ),
    body,
  )
  const motion = bindSheet(dialog, () => {
    dialog.remove()
    onClose?.()
  })
  document.body.append(dialog)
  motion.open(true, opener)
  return {
    dialog,
    body,
    get isOpen() {
      return motion.isOpen
    },
    close: motion.close,
  }
}
