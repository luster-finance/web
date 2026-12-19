import { clusters } from "../catalog"
import { setText } from "../i18n/browser"
import { onSession } from "../privy"
import { ReadCache } from "../read-cache"
import { showToast } from "../toast"
import { h, short } from "../ui"
import { walletScope } from "../wallet-scope"
import { openSheet, type Sheet } from "./sheet"

export const feeReserve = 10_000_000
const balances = new WeakMap<
  NonNullable<ReturnType<typeof walletScope>>,
  {
    cache: ReadCache<number>
    rpc: string
    value: number | null
  }
>()
export function walletBalance() {
  const scope = walletScope()
  const entry = scope && balances.get(scope)
  return entry?.rpc === clusters.devnet.rpc ? entry.value : null
}

export function invalidateBalance(address: string) {
  const scope = walletScope()
  if (scope?.address === address) balances.delete(scope)
}

export async function readBalance(address: string, reuse = true) {
  const scope = walletScope()
  if (scope?.address !== address) return null
  const rpc = clusters.devnet.rpc
  let entry = balances.get(scope)
  if (entry?.rpc !== rpc) {
    entry = { cache: new ReadCache<number>(3000), rpc, value: null }
    balances.set(scope, entry)
  }
  const value = await entry.cache.read(
    rpc,
    async () => {
      const response = await fetch(rpc, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getBalance",
          params: [address, { commitment: "confirmed" }],
        }),
      })
      const body: { result?: { value?: unknown } } = await response.json()
      const value = body.result?.value
      if (!response.ok || typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
        throw new Error("Could not read the balance.")
      return value
    },
    reuse,
  )
  if (walletScope() !== scope || clusters.devnet.rpc !== rpc || balances.get(scope) !== entry)
    return null
  if (entry.value !== value) {
    entry.value = value
    document.dispatchEvent(new Event("luster-balance"))
  }
  return value
}
export const solAmount = (lamports: number | null) =>
  lamports === null
    ? "— SOL"
    : (lamports / 1e9).toLocaleString("en-US", { maximumFractionDigits: 9 }) + " SOL"
/** Four decimals, as Profile shows a balance: 0.0915 SOL. */
export const solBalance = (lamports: number | null) =>
  lamports === null ? "— SOL" : (lamports / 1e9).toFixed(4) + " SOL"

export function openDeposit(event?: MouseEvent, opener?: HTMLElement) {
  const scope = walletScope()
  if (!scope) return
  const { address } = scope
  let timer: ReturnType<typeof setTimeout> | undefined
  let unsubscribe: (() => void) | undefined
  const closeOnRoute = () => sheet.close()
  let initial = walletBalance()
  const amount = h("b", {}, solAmount(walletBalance()))
  const status = h("p", { role: "status", className: "fine" }, "Waiting for SOL…")
  const addressText = h("code", {}, address)
  const copyLabel = h("span", { className: "sr-only", role: "status" }, "Copy address")
  const icon = h("span", { className: "copy-icon", ariaHidden: "true" })
  const copy = h(
    "button",
    {
      type: "button",
      className: "btn btn-primary deposit-copy",
      ariaLabel: "Copy address",
      onclick: async () => {
        try {
          await navigator.clipboard.writeText(address)
          window.getSelection()?.removeAllRanges()
          icon.className = "copy-check"
          icon.textContent = "✓"
          copyLabel.className = "sr-only"
          setText(copyLabel, "Copied")
          if (walletScope() === scope && sheet.isOpen)
            showToast({ kind: "success", title: "Address copied", detail: short(address) })
        } catch {
          icon.className = "copy-icon"
          icon.textContent = ""
          copyLabel.className = "copy-help"
          setText(copyLabel, "Select and copy the address")
          const range = document.createRange()
          range.selectNodeContents(addressText)
          const selection = window.getSelection()
          selection?.removeAllRanges()
          selection?.addRange(range)
        }
      },
    },
    addressText,
    icon,
    copyLabel,
  )
  const sheet: Sheet = openSheet(
    "Add SOL",
    [
      h("p", { className: "deposit-balance" }, amount),
      h("p", { className: "fine" }, "0.01 SOL to draw"),
      status,
    ],
    {
      title: "Add SOL",
      actions: h("div", {}, copy),
      onClose() {
        clearTimeout(timer)
        unsubscribe?.()
        document.removeEventListener("luster-route", closeOnRoute)
      },
      opener:
        opener ?? (event?.currentTarget instanceof HTMLElement ? event.currentTarget : undefined),
    },
  )
  if (event && event.detail > 0) {
    sheet.dialog.dataset.depositPointer = ""
    sheet.dialog.addEventListener("keydown", () => delete sheet.dialog.dataset.depositPointer, {
      capture: true,
      once: true,
    })
  }
  unsubscribe = onSession(() => {
    if (walletScope() !== scope) sheet.close()
  })
  document.addEventListener("luster-route", closeOnRoute)
  const poll = async () => {
    try {
      const value = await readBalance(address)
      if (value === null || !sheet.isOpen) return
      setText(amount, solAmount(value))
      initial ??= value
      setText(
        status,
        value > initial
          ? `${solAmount(value - initial)} arrived`
          : value >= feeReserve
            ? "Ready to draw"
            : "Waiting for SOL…",
      )
    } catch {
      if (sheet.isOpen) setText(status, "Could not read the balance. Retrying…")
    }
    if (sheet.isOpen) timer = setTimeout(poll, 4500)
  }
  void poll()
}
