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
    if (dialog.dataset.suspended) return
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

/**
 * Runs `task` with every open sheet out of the way, then puts them back as they were. A modal dialog makes the
 * rest of the page inert, including a wallet prompt the sign-in provider renders into the page: while the
 * wallet asks for a signature, the sheets step aside so that prompt can be seen and answered.
 */
export async function withoutSheets<T>(task: () => Promise<T>): Promise<T> {
  const sheets = [...document.querySelectorAll<HTMLDialogElement>("dialog.sheet[open]")].map(
    (dialog) => ({ dialog, scroll: dialog.scrollTop }),
  )
  for (const { dialog } of sheets) {
    dialog.dataset.suspended = "1"
    dialog.close()
  }
  try {
    return await task()
  } finally {
    for (const { dialog, scroll } of sheets) {
      delete dialog.dataset.suspended
      if (dialog.isConnected) {
        dialog.showModal()
        dialog.scrollTop = scroll
      }
    }
  }
}
