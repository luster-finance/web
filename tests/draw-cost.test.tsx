import { expect, test } from "bun:test"

import { renderToStaticMarkup } from "react-dom/server"

import { drawPrice } from "../src/gacha/draw-price"
import { sol } from "../src/gacha/purchase-view"
import type { Display } from "../src/i18n/server"
import { MarketCatalog } from "../src/market-catalog"
import { DrawBar } from "../src/market-page"
import { ProfilePage } from "../src/profile-page"

const display: Display = {
  locale: "ja",
  currency: "JPY",
  rates: null,
  rateDate: null,
  linkedLocale: true,
}

test("draw controls describe their price and network cost in the first HTML", () => {
  for (const [id, view] of Object.entries({
    "market-draw-cost": <MarketCatalog display={display} first={1} />,
    "profile-draw-cost": <ProfilePage display={display} />,
    "bar-draw-cost": <DrawBar display={display} />,
  })) {
    const html = renderToStaticMarkup(view)
    expect(html).toContain(`aria-describedby="${id}"`)
    expect(html).toContain(`id="${id}"`)
    expect(html).toContain(sol(drawPrice()!))
    expect(html).toContain("+ ネットワーク費用")
  }
})
