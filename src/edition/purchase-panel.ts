import { purchaseView, type PurchaseState } from "../gacha/purchase-view"
import { setText, textNode } from "../i18n/browser"
import { showDrawFee } from "./draw-cost"
import { leavePurchaseToast, tellPurchase } from "./purchase-toast"

/**
 * Draws the purchase state into the button the server rendered (src/market-page.tsx) and into the fixed bar of a
 * phone. The elements stay the same, so nothing moves and focus is never lost. Failures and refunds go to a toast.
 * A cancelled press is only read out.
 */
export function purchasePanel({
  action,
  bar,
  waitingForCancelledDraw,
  onDraw,
  onCheck,
  onStock,
  signal,
}: {
  action: HTMLElement
  bar: HTMLElement
  waitingForCancelledDraw: () => boolean
  onDraw: (event: MouseEvent) => void
  onCheck: () => void
  onStock: (soldOut: boolean) => void
  signal: AbortSignal
}) {
  const button = action.querySelector("button")!
  const cost = action.querySelector<HTMLElement>(".network-cost dd")!
  const barCost = bar.querySelector<HTMLElement>(".draw-cost-fee")!
  const announcement = action.querySelector<HTMLElement>("[role=status]")!
  const controls = [button, bar.querySelector("button")!]
  let shown: PurchaseState | undefined
  let look: "draw" | "blocked" = "blocked"
  let label: string | undefined
  signal.addEventListener("abort", leavePurchaseToast, { once: true })

  for (const control of controls) {
    control.onclick = (event) => {
      if (look === "blocked") event.preventDefault()
      else onDraw(event)
    }
  }

  const visibleCost = ({ cost, own }: PurchaseState) => (own?.unread ? (cost ?? null) : cost)

  return function show(
    state: PurchaseState,
    {
      tell = true,
      asked = !!(shown?.own || shown?.checking || state.after?.kind === "expiredPress"),
      unseen = false,
    } = {},
  ) {
    const view = purchaseView(state)
    const before = shown && purchaseView(shown)
    const waiting = waitingForCancelledDraw()
    const nextLook = waiting ? "blocked" : unseen ? "draw" : view.look
    const nextLabel = waiting ? "Checking…" : unseen ? "Draw now" : view.label
    action.dataset.purchaseStep = view.step
    const nextCost = visibleCost(state)
    if (!shown || visibleCost(shown) !== nextCost) {
      showDrawFee(cost, nextCost)
      showDrawFee(barCost, nextCost)
    }
    if (nextLabel !== label || nextLook !== look) {
      look = nextLook
      label = nextLabel
      for (const control of controls) {
        control.dataset.look = look
        if (look === "blocked") control.setAttribute("aria-disabled", "true")
        else control.removeAttribute("aria-disabled")
        control.replaceChildren(textNode(label))
      }
    }
    if (!before || (before.step === "soldOut") !== (view.step === "soldOut"))
      onStock(view.step === "soldOut")
    if (view.spoken !== (before?.spoken ?? "")) setText(announcement, view.spoken)
    if (tell) tellPurchase(state, view.notice, asked, onCheck)
    shown = state
  }
}
