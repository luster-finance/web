import {
  aboutSol,
  purchaseView,
  solAmount,
  type Look,
  type PurchaseState,
} from "../gacha/purchase-view"
import { display, setText, textNode } from "../i18n/browser"
import { message } from "../i18n/messages"
import { h } from "../ui"
import { txLink } from "../v3/view"

/**
 * Draws the purchase state into the panel's own button and status line, and into the fixed bar of a phone. Every
 * state has the same height, and the buttons stay the same elements, so nothing moves and focus is never lost.
 */
export function purchasePanel({
  action,
  bar,
  priceBox,
  price,
  onDraw,
  onCheck,
  onStock,
}: {
  action: HTMLElement
  bar: HTMLElement
  priceBox: HTMLElement
  /** Lamports. */
  price: number
  onDraw: () => void
  onCheck: () => void
  onStock: (soldOut: boolean) => void
}) {
  const button = action.querySelector("button")!
  const description = action.querySelector<HTMLElement>(".status")!
  const barButton = bar.querySelector("button")!
  const controls = [button, barButton]
  // Only the buyer's own purchase and the answer to a press are read out, never other people's draws.
  const announcement = h("p", { className: "sr-only", role: "status" })
  const cost = h("dd")
  let shown: PurchaseState | undefined
  let look: Look = "blocked"
  let pressed = false

  const amount = solAmount(price)
  priceBox.replaceChildren(h("b", {}, amount), " ", h("small", {}, "SOL"))
  priceBox.classList.add("sol-price")
  priceBox.style.setProperty("--characters", String(amount.length))
  action.classList.add("purchase")
  action.prepend(
    h("dl", { className: "network-cost" }, h("dt", {}, "+ Network costs (non-refundable)"), cost),
  )
  action.append(announcement)
  description.id = "purchase-description"
  // The bar has no room for the name beside the longest label.
  bar.querySelector("b")!.className = "sr-only"
  bar.classList.add("purchase-bar")
  for (const control of controls) {
    control.disabled = false
    control.setAttribute("aria-describedby", description.id)
    control.onclick = () => {
      if (look === "blocked" || look === "working") return
      pressed = true
      if (look === "draw") onDraw()
      else onCheck()
    }
  }

  function showCost(value: PurchaseState["cost"]) {
    if (value === undefined)
      cost.replaceChildren(h("span", { className: "sk", ariaHidden: "true" }, aboutSol(3e6)))
    else setText(cost, value === null ? "—" : aboutSol(value))
  }

  return function show(state: PurchaseState) {
    const view = purchaseView(state)
    const before = shown && purchaseView(shown)
    if (!shown || shown.cost !== state.cost) showCost(state.cost)
    if (view.label !== before?.label || view.look !== before.look) {
      look = view.look
      for (const control of controls) {
        control.dataset.look = look
        control.classList.toggle("btn-primary", look !== "check")
        control.classList.toggle("btn-secondary", look === "check")
        if (look === "blocked" || look === "working") control.setAttribute("aria-disabled", "true")
        else control.removeAttribute("aria-disabled")
        control.replaceChildren(
          ...(look === "working" ? [h("span", { className: "spinner", ariaHidden: "true" })] : []),
          textNode(view.label),
        )
      }
      onStock(view.step === "soldOut")
    }
    if (view.description !== before?.description || view.signature !== before.signature)
      description.replaceChildren(
        textNode(view.description),
        ...(view.signature ? [" ", txLink(view.signature, "Transaction")] : []),
      )
    if (
      before &&
      (view.label !== before.label || view.description !== before.description) &&
      (pressed || state.own || shown?.own)
    ) {
      const { locale } = display()
      announcement.textContent = [view.label, view.description]
        .filter(Boolean)
        .map((text) => message(text, locale))
        .join(" ")
      if (look === "draw") pressed = false
    }
    shown = state
  }
}
