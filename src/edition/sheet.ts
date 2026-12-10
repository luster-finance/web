import { h } from "../ui.ts"

type Child = Parameters<typeof h>[2]
export interface Sheet {
  dialog: HTMLDialogElement
  body: HTMLElement
  close(): void
}
// A modal sheet (bottom sheet on phones) for everything that is not one of the two pages: a coin, the draw
// result, the token payment and how a draw is decided. It sits in the top layer, so opening it moves nothing.
export function openSheet(label: string, content: Child, onClose?: () => void): Sheet {
  const body = h("div", { className: "sheet-body" }, content)
  const dialog = h(
    "dialog",
    { className: "sheet", ariaLabel: label },
    h(
      "button",
      {
        type: "button",
        className: "sheet-close",
        ariaLabel: "Close",
        onclick: () => dialog.close(),
      },
      "×",
    ),
    body,
  )
  dialog.addEventListener("close", () => {
    dialog.remove()
    onClose?.()
  })
  // A click on the backdrop lands on the dialog element itself.
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close()
  })
  document.body.append(dialog)
  dialog.showModal()
  return { dialog, body, close: () => dialog.close() }
}
