import { aboutSol, purchaseView, type Look, type PurchaseState } from "../gacha/purchase-view"
import { display, setText, textNode } from "../i18n/browser"
import { message } from "../i18n/messages"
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
  // Only the buyer's own purchase and the answer to a press are read out, never other people's draws.
  const announcement = action.querySelector<HTMLElement>("[role=status]")!
  const controls = [button, bar.querySelector("button")!]
  let shown: PurchaseState | undefined
  let look: Look = "blocked"
  let pressed = false
  signal.addEventListener("abort", leavePurchaseToast, { once: true })

  for (const control of controls) {
    control.onclick = (event) => {
      if (look === "blocked" || look === "working") return
      pressed = true
      if (look === "draw") onDraw(event)
      else if (look === "reload") location.reload()
      else onCheck()
    }
  }

  function showCost(value: PurchaseState["cost"]) {
    if (value === undefined)
      cost.replaceChildren(h("span", { className: "sk", ariaHidden: "true" }, aboutSol(3e6)))
    else setText(cost, value === null ? "—" : aboutSol(value))
  }

  const visibleCost = ({ cost, own }: PurchaseState) => (own?.unread ? (cost ?? null) : cost)

  return function show(state: PurchaseState) {
    const view = purchaseView(state)
    const before = shown && purchaseView(shown)
    const nextCost = visibleCost(state)
    if (!shown || visibleCost(shown) !== nextCost) showCost(nextCost)
    if (view.label !== before?.label || view.look !== before.look) {
      look = view.look
      for (const control of controls) {
        control.dataset.look = look
        const secondary = look === "check" || look === "reload"
        control.classList.toggle("btn-primary", !secondary)
        control.classList.toggle("btn-secondary", secondary)
        if (look === "blocked" || look === "working") control.setAttribute("aria-disabled", "true")
        else control.removeAttribute("aria-disabled")
        control.replaceChildren(
          ...(look === "working" ? [h("span", { className: "spinner", ariaHidden: "true" })] : []),
          textNode(view.label),
        )
      }
      onStock(view.step === "soldOut")
    }
    tellPurchase(
      state,
      view.notice,
      !!(shown?.own || shown?.checking || state.after?.kind === "expiredPress"),
    )
    // The notice reads itself out when it appears. A later press is announced as usual.
    if (view.notice?.about === "walletDidNotSign" && before?.notice?.about !== "walletDidNotSign") {
      announcement.textContent = ""
      pressed = false
    } else if (
      before &&
      (view.label !== before.label || view.spoken !== before.spoken) &&
      (pressed || state.own || shown?.own)
    ) {
      const { locale } = display()
      announcement.textContent = [view.label, view.spoken]
        .filter(Boolean)
        .map((text) => message(text, locale))
        .join(" ")
      if (look === "draw") pressed = false
    }
    shown = state
  }
}
