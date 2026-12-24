import { aboutSol, purchaseView, type PurchaseState } from "../gacha/purchase-view"
import { setText, textNode } from "../i18n/browser"
import { h } from "../ui"
import { leavePurchaseToast, tellPurchase } from "./purchase-toast"

/**
 * Draws the purchase state into the button the server rendered (src/market-page.tsx) and into the fixed bar of a
 * phone. The elements stay the same, so nothing moves and focus is never lost. Failures and refunds go to a toast.
 */
export function purchasePanel({
  action,
  bar,
  onDraw,
  onCheck,
  onStock,
  signal,
}: {
  action: HTMLElement
  bar: HTMLElement
  onDraw: (event: MouseEvent) => void
  onCheck: () => void
  onStock: (soldOut: boolean) => void
  signal: AbortSignal
}) {
  const button = action.querySelector("button")!
  const cost = action.querySelector<HTMLElement>(".network-cost dd")!
  const controls = [button, bar.querySelector("button")!]
  let shown: PurchaseState | undefined
  let look: "draw" | "blocked" = "blocked"
  signal.addEventListener("abort", leavePurchaseToast, { once: true })

  for (const control of controls) {
    control.onclick = (event) => {
      if (look === "draw") onDraw(event)
    }
  }

  function showCost(value: PurchaseState["cost"]) {
    if (value === undefined)
      cost.replaceChildren(h("span", { className: "sk", ariaHidden: "true" }, aboutSol(3e6)))
    else setText(cost, value === null ? "—" : aboutSol(value))
  }

  return function show(state: PurchaseState, tell = true) {
    const view = purchaseView(state)
    const before = shown && purchaseView(shown)
    action.dataset.purchaseStep = view.step
    if (!shown || shown.cost !== state.cost) showCost(state.cost)
    if (view.label !== before?.label || view.look !== before.look) {
      look = view.look
      for (const control of controls) {
        control.dataset.look = look
        if (look === "blocked") control.setAttribute("aria-disabled", "true")
        else control.removeAttribute("aria-disabled")
        control.replaceChildren(textNode(view.label))
      }
      onStock(view.step === "soldOut")
    }
    if (tell) tellPurchase(state, view.notice, !!(shown?.own || shown?.checking), onCheck)
    shown = state
  }
}
