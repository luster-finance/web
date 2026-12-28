import { onSession } from "./privy"
import { showToast } from "./toast"
import { h, short } from "./ui"
import { walletScope } from "./wallet-scope"

const icons = {
  copy: "M8 8V5.5A1.5 1.5 0 0 1 9.5 4h9A1.5 1.5 0 0 1 20 5.5v9a1.5 1.5 0 0 1-1.5 1.5H16M5.5 8h9A1.5 1.5 0 0 1 16 9.5v9a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 4 18.5v-9A1.5 1.5 0 0 1 5.5 8Z",
  check: "m5 12.5 4.5 4.5L19 7.5",
}

function copyGlyph(name: keyof typeof icons) {
  const ns = "http://www.w3.org/2000/svg"
  const svg = document.createElementNS(ns, "svg")
  svg.setAttribute("viewBox", "0 0 24 24")
  svg.classList.add("copy-button-icon")
  svg.dataset.icon = name
  const path = document.createElementNS(ns, "path")
  path.setAttribute("d", icons[name])
  svg.append(path)
  return svg
}

function showCopyToast(kind: "success" | "error", title: string, detail: string) {
  const scope = walletScope()
  if (!scope) return
  let unsubscribe: (() => void) | undefined
  const dismiss = showToast({
    kind,
    title,
    detail,
    onVisibility: (visibility) => {
      if (visibility === "dismissed") unsubscribe?.()
    },
  })
  if (dismiss)
    unsubscribe = onSession(() => {
      if (walletScope() !== scope) dismiss()
    })
}

type CopyButtonOptions = {
  value: string
  isCurrent: () => boolean
  getContext?: () => object | null
  label?: string
  showAddress?: () => HTMLElement
  onResult?: (copied: boolean) => void
  signal?: AbortSignal
  className?: string
  attrs?: { role: "menuitem"; tabIndex: -1 }
  onCopied?: (event: MouseEvent) => void
}

export function copyButton({
  value,
  isCurrent,
  getContext,
  label,
  showAddress,
  onResult,
  signal,
  className,
  attrs,
  onCopied,
}: CopyButtonOptions) {
  let latest = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  signal?.addEventListener("abort", () => clearTimeout(timer), { once: true })
  const button = h(
    "button",
    {
      type: "button",
      ...attrs,
      className: ["copy-button", label && "btn", className].filter(Boolean).join(" "),
      ariaLabel: label ?? "Copy address",
      onclick: async (event: MouseEvent) => {
        const context = getContext?.()
        if (context === null || !isCurrent()) return
        const request = ++latest
        const active = () =>
          request === latest && button.isConnected && isCurrent() && getContext?.() === context
        clearTimeout(timer)
        delete button.dataset.copied
        try {
          await navigator.clipboard.writeText(value)
        } catch {
          if (!active()) return
          const address = showAddress?.()
          if (address) {
            const range = document.createRange()
            range.selectNodeContents(address)
            const selection = document.getSelection()
            selection?.removeAllRanges()
            selection?.addRange(range)
          }
          if (onResult) onResult(false)
          else showCopyToast("error", "Copy failed", value)
          return
        }
        if (!active()) return
        if (showAddress && document.getSelection()?.toString() === value)
          document.getSelection()?.removeAllRanges()
        button.dataset.copied = ""
        timer = setTimeout(() => delete button.dataset.copied, 2000)
        onCopied?.(event)
        if (onResult) onResult(true)
        else showCopyToast("success", "Address copied", short(value))
      },
    },
    label,
    h(
      "span",
      { className: "copy-button-glyph", ariaHidden: "true" },
      copyGlyph("copy"),
      copyGlyph("check"),
    ),
  )
  return button
}
