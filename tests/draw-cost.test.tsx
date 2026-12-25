import { expect, spyOn, test } from "bun:test"
import { fileURLToPath } from "node:url"

import { renderToStaticMarkup } from "react-dom/server"

import { DrawCost } from "../src/draw-cost"
import { readUntilKnown } from "../src/edition/draw-cost"
import { drawPrice } from "../src/gacha/draw-price"
import { NetworkCostRateLimit } from "../src/gacha/network-cost"
import { sol } from "../src/gacha/purchase-view"
import type { Display } from "../src/i18n/server"
import { MarketCatalog } from "../src/market-catalog"
import { DrawBar, MarketPage } from "../src/market-page"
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
    expect(html).toContain("+ 費用(返金なし)")
  }
})

test("the row the result sheet copies is part of the page React hydrates", () => {
  const html = renderToStaticMarkup(<MarketPage display={display} />)
  expect(html).toContain('<div hidden=""><div id="result-draw-cost-source"')
  expect(html).not.toContain("<template")
})

test("the short fee name says in every language that it is not refunded", () => {
  for (const [locale, name] of [
    ["en", "+ Fee (no refund)"],
    ["ja", "+ 費用(返金なし)"],
    ["zh-CN", "+ 费用(不退还)"],
    ["ko", "+ 비용(환불 안 됨)"],
  ] as const)
    expect(renderToStaticMarkup(<DrawCost id="fee" display={{ ...display, locale }} />)).toContain(
      name,
    )
})

test("a fee that cannot be read is asked for again, less and less often, until it arrives", async () => {
  const clock = spyOn(Date, "now").mockReturnValue(0)
  const waits: number[] = []
  let reads = 0
  let unreadable = 0
  try {
    const value = await readUntilKnown({
      async read() {
        reads++
        if (reads === 2) throw new NetworkCostRateLimit("45")
        if (reads < 7) throw new Error("No fee answer")
        return 3_000_000
      },
      onUnreadable: () => unreadable++,
      async wait(until) {
        waits.push(until)
        return true
      },
    })
    expect(value).toBe(3_000_000)
    expect(unreadable).toBe(6)
    expect(waits).toEqual([5_000, 45_000, 20_000, 40_000, 60_000, 60_000])
  } finally {
    clock.mockRestore()
  }
})

test("a page that was left asks for no more fees", async () => {
  let reads = 0
  const value = await readUntilKnown({
    read() {
      reads++
      return Promise.reject(new Error("No fee answer"))
    },
    onUnreadable() {},
    wait: async () => false,
  })
  expect(value).toBeUndefined()
  expect(reads).toBe(1)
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
