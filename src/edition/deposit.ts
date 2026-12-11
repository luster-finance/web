import { clusters } from "../catalog"
import { setText } from "../i18n/browser"
import { onSession, session } from "../privy"
import { h } from "../ui"
import { openSheet, type Sheet } from "./sheet"

export const feeReserve = 10_000_000
let funds: { address: string; lamports: number } | null = null
export const walletBalance = () =>
  funds?.address === session().wallet?.address ? (funds?.lamports ?? null) : null

export async function readBalance(address: string) {
  const { Connection, PublicKey } = await import("@solana/web3.js")
  const value = await new Connection(clusters.devnet.rpc, "confirmed").getBalance(
    new PublicKey(address),
  )
  if (session().wallet?.address !== address) return null
  funds = { address, lamports: value }
  document.dispatchEvent(new Event("luster-balance"))
  return value
}
export const solAmount = (lamports: number | null) =>
  lamports === null
    ? "— SOL"
    : (lamports / 1e9).toLocaleString("en-US", { maximumFractionDigits: 9 }) + " SOL"
/** Four decimals, as Profile shows a balance: 0.0915 SOL. */
export const solBalance = (lamports: number | null) =>
  lamports === null ? "— SOL" : (lamports / 1e9).toFixed(4) + " SOL"

export function openDeposit() {
  const address = session().wallet?.address
  if (!address) return
  let timer: ReturnType<typeof setTimeout> | undefined
  let unsubscribe: (() => void) | undefined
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
      h("h2", {}, "Add SOL"),
      h("p", { className: "deposit-balance" }, amount),
      h("p", { className: "fine" }, "0.01 SOL to draw"),
      copy,
      status,
    ],
    () => {
      clearTimeout(timer)
      unsubscribe?.()
    },
  )
  unsubscribe = onSession((s) => {
    if (s.wallet?.address !== address) sheet.close()
  })
  const poll = async () => {
    try {
      const value = await readBalance(address)
      if (value === null || !sheet.dialog.open) return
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
      setText(status, "Could not read the balance. Retrying…")
    }
    if (sheet.dialog.open) timer = setTimeout(poll, 4500)
  }
  void poll()
}
