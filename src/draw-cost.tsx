import type { CSSProperties } from "react"

import { ByRentReturn } from "./by-rent-return"
import { drawPrice } from "./gacha/draw-price"
import { sol } from "./gacha/purchase-view"
import { labels } from "./i18n/labels"
import type { Display } from "./i18n/server"

export function DrawCost({
  id,
  display,
  rentReturns,
  stacked = false,
}: {
  id: string
  display: Display
  rentReturns: boolean
  stacked?: boolean
}) {
  const { copy } = labels(display)
  const price = drawPrice()
  const amount = price === null ? "—" : sol(price)
  return (
    <div
      id={id}
      className={stacked ? "draw-cost draw-cost-stacked" : "draw-cost"}
      style={{ "--characters": amount.length } as CSSProperties}
    >
      <span className={stacked ? "draw-cost-label" : "sr-only"}>{copy("Per draw")}</span>{" "}
      <span className="draw-cost-price">
        <span>{amount}</span>
      </span>{" "}
      <span className="draw-cost-label">
        <ByRentReturn
          rentReturns={rentReturns}
          returned={copy("+ Fee (part returned)")}
          kept={copy("+ Fee (no refund)")}
        />
      </span>{" "}
      <span className="draw-cost-fee">
        <span className="sk" aria-hidden="true">
          {copy("≈0.003 SOL")}
        </span>
      </span>
    </div>
  )
}
