import { clusters } from "../clusters"
import { copyButton } from "../copy-button"
import { fetchRpc } from "../gacha/purchase-rpc"
import { setText } from "../i18n/browser"
import { onSession } from "../privy"
import { ReadCache, SHARED_READ_MS } from "../read-cache"
import { h } from "../ui"
import { walletScope } from "../wallet-scope"
import { readBalanceForDraw } from "./draw-balance"
import { openSheet, type Sheet, type SheetHandoff } from "./sheet"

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
      const response = await fetchRpc(rpc, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getBalance",
          params: [address, { commitment: "confirmed" }],
        }),
        signal: AbortSignal.timeout(SHARED_READ_MS),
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

export function openDeposit(event?: MouseEvent, handoff?: SheetHandoff) {
  const scope = walletScope()
  if (!scope) return
  const { address } = scope
  let timer: ReturnType<typeof setTimeout> | undefined
  let unsubscribe: (() => void) | undefined
  const closeOnRoute = () => sheet.dispose()
  let initial = walletBalance()
  const amount = h("b")
  const showAmount = (lamports: number | null) => {
    const text = solAmount(lamports)
    amount.style.setProperty("--characters", String(text.length))
    setText(amount, text)
  }
  showAmount(walletBalance())
  const status = h("p", { role: "status", className: "fine" }, "Waiting for SOL…")
  let needed: number | undefined
  const required = h(
    "p",
    { className: "fine" },
    h("span", { className: "sk", ariaHidden: "true" }, "0.0000 SOL to draw"),
  )
  readBalanceForDraw().then(
    (value) => {
      needed = value
      setText(required, `${solAmount(value)} to draw`)
    },
    () => required.replaceChildren(), // Without the amount the sheet says neither what is needed nor "Ready".
  )
  const copy = copyButton({
    value: address,
    variant: "filled",
    isCurrent: () => walletScope() === scope && sheet.isOpen,
  })
  const sheet: Sheet = openSheet(
    "Add SOL",
    [h("p", { className: "deposit-balance" }, amount), required, status],
    {
      title: "Add SOL",
      actions: h("div", {}, copy),
      onClose() {
        clearTimeout(timer)
        unsubscribe?.()
        document.removeEventListener("luster-route", closeOnRoute)
      },
      opener:
        handoff?.trigger ??
        (event?.currentTarget instanceof HTMLElement ? event.currentTarget : undefined),
      handoff,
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
    if (walletScope() !== scope) sheet.dispose()
  })
  document.addEventListener("luster-route", closeOnRoute)
  const poll = async () => {
    try {
      const value = await readBalance(address)
      if (value === null || !sheet.dialog.open) return
      showAmount(value)
      initial ??= value
      setText(
        status,
        value > initial
          ? `${solAmount(value - initial)} arrived`
          : needed !== undefined && value >= needed
            ? "Ready to draw"
            : "Waiting for SOL…",
      )
    } catch {
      if (sheet.dialog.open) setText(status, "Could not read the balance. Retrying…")
    }
    if (sheet.dialog.open) timer = setTimeout(poll, 4500)
  }
  void poll()
}
