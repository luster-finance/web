// The one copy control: a 40px icon button named "Copy address". Success swaps the icon to a check for 2 s and
// announces "Address copied" through the shared toast (role=status); failure announces "Copy failed" with the
// full value so it can be selected by hand. Focus stays on the button unless `onCopied` moves it.
import { showToast } from "./toast"
import { h, short } from "./ui"

const ns = "http://www.w3.org/2000/svg"
const icons = {
  copy: "M8 8V5.5A1.5 1.5 0 0 1 9.5 4h9A1.5 1.5 0 0 1 20 5.5v9a1.5 1.5 0 0 1-1.5 1.5H16M5.5 8h9A1.5 1.5 0 0 1 16 9.5v9a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 4 18.5v-9A1.5 1.5 0 0 1 5.5 8Z",
  check: "m5 12.5 4.5 4.5L19 7.5",
}

function icon(name: keyof typeof icons) {
  const svg = document.createElementNS(ns, "svg")
  svg.setAttribute("aria-hidden", "true")
  svg.setAttribute("viewBox", "0 0 24 24")
  svg.classList.add("copy-button-icon")
  svg.dataset.icon = name
  const path = document.createElementNS(ns, "path")
  path.setAttribute("d", icons[name])
  svg.append(path)
  return svg
}

export type CopyButtonOptions = {
  value: string
  /** Message key of the accessible name. */
  label?: string
  className?: string
  /** Extra attributes, such as `role: "menuitem"` inside a menu. */
  attrs?: Record<string, unknown>
  /** False once the wallet or view the button was made for is gone; nothing is announced then. */
  isCurrent?: () => boolean
  onCopied?: () => void
  /** Selected on failure, so the value can be copied by hand where it is shown in full. */
  select?: Element
}

export const copiedFor = 2000

export function copyButton({
  value,
  label = "Copy address",
  className,
  attrs,
  isCurrent = () => true,
  onCopied,
  select,
}: CopyButtonOptions) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const button = h(
    "button",
    {
      type: "button",
      ...attrs,
      className: ["copy-button", className].filter(Boolean).join(" "),
      ariaLabel: label,
      onclick: async () => {
        try {
          if (!navigator.clipboard) throw new Error("Clipboard unavailable")
          await navigator.clipboard.writeText(value)
        } catch {
          if (!isCurrent()) return
          if (select) {
            const range = document.createRange()
            range.selectNodeContents(select)
            getSelection()?.removeAllRanges()
            getSelection()?.addRange(range)
          }
          showToast({ kind: "error", title: "Copy failed", detail: value })
          return
        }
        if (!isCurrent()) return
        clearTimeout(timer)
        button.dataset.copied = ""
        timer = setTimeout(() => delete button.dataset.copied, copiedFor)
        onCopied?.()
        showToast({ kind: "success", title: "Address copied", detail: short(value) })
      },
    },
    icon("copy"),
    icon("check"),
  )
  return button
}
