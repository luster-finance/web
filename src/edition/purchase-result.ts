import type { BlockCheck } from "../gacha/block-check"
import { proofLimits } from "../gacha/purchase-view"
import { asset, coinDisplayName } from "../inventory/v3"
import { h, number, short } from "../ui"
import { addressLink } from "../v3/view"
import { drawResultFrame, resultPrize } from "./machine"

/** A finished purchase as the page saves it. It is only shown, never used to decide who owns a coin. */
export type PurchaseResult = {
  serial: number
  poolBefore: number
  buyer: string
  ticket: string
  /** The value of a recent block that the draw mixed in, and the slot the purchase landed in. */
  blockValue: string
  slot: number
}

const support = "support@luster.finance"

/** The coin a purchase delivered. `showCheck` replaces the block check in place, whenever its answer arrives. */
export function purchaseResultCard(result: PurchaseResult, check: BlockCheck, again?: () => void) {
  const { serial } = result
  const line = (tone: "ok" | "pending" | "bad", text: string) =>
    h(
      "li",
      { className: tone },
      h("span", { ariaHidden: "true" }, { ok: "✓", pending: "–", bad: "✗" }[tone]),
      h("span", {}, text),
    )
  const row = (label: string, value: Node | string) =>
    h("div", {}, h("dt", {}, label), h("dd", {}, value))

  const checks = h("ul", { className: "checks draw-checks" })
  const slot = row("Purchase slot", number(result.slot))
  const facts = h(
    "dl",
    { className: "facts" },
    row("Receipt", addressLink(result.ticket)),
    row("Block value", short(result.blockValue)),
    slot,
  )
  const proof = h(
    "details",
    { className: "proof" },
    h("summary", {}, "Proof"),
    checks,
    facts,
    h("p", { className: "proof-limits" }, proofLimits),
  )
  const drawAgain =
    again &&
    h("button", { type: "button", className: "btn btn-primary", onclick: again }, "Draw again")
  const coins = h("a", { className: "btn btn-secondary", href: "/profile" }, "Your coins")

  function lines({ kind }: BlockCheck) {
    const verified = line("ok", "Draw calculation verified with Luster’s proof")
    const received = line("ok", `Received by your wallet ${short(result.buyer)}`)
    switch (kind) {
      case "checking":
        return [
          verified,
          h("li", { ariaHidden: "true" }, h("span"), h("span", { className: "sk" }, "\u00a0")),
          received,
        ]
      case "matched":
        return [verified, line("ok", "Block value matches 2 network providers"), received]
      case "unchecked":
        return [
          verified,
          line(
            "pending",
            "Block value not checked on this device. It can only be checked for about 2 minutes after purchase.",
          ),
          received,
        ]
      case "mismatched":
        return [
          line("bad", "Block value doesn’t match"),
          line("pending", "The draw was calculated with the value that doesn’t match"),
          received,
        ]
    }
  }

  let contradicted = false
  function showCheck(next: BlockCheck) {
    checks.replaceChildren(...lines(next))
    if (next.kind !== "mismatched" || contradicted) return
    contradicted = true
    slot.before(row("Provider value", short(next.value)))
    proof.before(
      h(
        "div",
        { className: "notice error" },
        h("p", { role: "alert" }, "Block value doesn’t match. This result can’t be confirmed."),
        h(
          "a",
          { className: "support-link", href: "mailto:" + support },
          "purchase.contact",
          h("span", {}, support),
        ),
      ),
    )
    proof.open = true
    if (drawAgain && document.activeElement === drawAgain) coins.focus({ preventScroll: true })
    drawAgain?.remove()
  }

  const card = drawResultFrame(
    coinDisplayName(asset(serial)),
    serial,
    [...resultPrize(serial, result.poolBefore), proof],
    drawAgain && h("div", {}, drawAgain, coins),
  )
  showCheck(check)
  return { ...card, showCheck }
}
