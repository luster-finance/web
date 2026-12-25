import { expect, test } from "bun:test"
import { fileURLToPath } from "node:url"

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

test("the coin's own page shows its cost in the first HTML", async () => {
  // Keep server-module mocks out of the rest of the unit suite.
  const run = Bun.spawn(
    [process.execPath, "test", fileURLToPath(new URL("./fixtures/coin-page.tsx", import.meta.url))],
    { stdout: "pipe", stderr: "pipe" },
  )
  const [code, stdout, stderr] = await Promise.all([
    run.exited,
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
  ])
  expect(code, stdout + stderr).toBe(0)
})
