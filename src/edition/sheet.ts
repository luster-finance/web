import { h } from "../ui.ts"

type Child = Parameters<typeof h>[2]
const suspendedCloses = new WeakMap<HTMLDialogElement, number>()
export interface Sheet {
  dialog: HTMLDialogElement
  body: HTMLElement
  close(): void
}
// A modal sheet (bottom sheet on phones) for everything that is not one of the two pages: a coin, the draw
// result, the token payment and how a draw is decided. It sits in the top layer, so opening it moves nothing.
export function openSheet(
  label: string,
  content: Child,
  onClose?: () => void,
  canClose = () => true,
): Sheet {
  const close = () => {
    if (canClose()) dialog.close()
  }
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
        onclick: close,
      },
      "×",
    ),
    body,
  )
  dialog.addEventListener("close", () => {
    const pending = suspendedCloses.get(dialog) ?? 0
    if (pending) {
      suspendedCloses.set(dialog, pending - 1)
      return
    }
    dialog.remove()
    onClose?.()
  })
  // A click on the backdrop lands on the dialog element itself.
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) close()
  })
  dialog.addEventListener("cancel", (event) => {
    if (!canClose()) event.preventDefault()
  })
  document.body.append(dialog)
  dialog.showModal()
  return { dialog, body, close }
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
    suspendedCloses.set(dialog, (suspendedCloses.get(dialog) ?? 0) + 1)
    dialog.close()
  }
  try {
    return await task()
  } finally {
    for (const { dialog, scroll } of sheets) {
      if (dialog.isConnected) {
        dialog.showModal()
        dialog.scrollTop = scroll
      }
    }
  }
}
