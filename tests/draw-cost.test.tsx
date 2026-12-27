import { expect, spyOn, test } from "bun:test"
import { fileURLToPath } from "node:url"

import { renderToStaticMarkup } from "react-dom/server"

import { networkCost } from "../src/edition/draw-balance"
import { mountDrawCost, readUntilKnown } from "../src/edition/draw-cost"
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
const textOf = (html: string) => html.replace(/<[^>]*>/g, "")

const feeNames = [
  ["en", "+ Fee (no refund)", "+ Network costs (non-refundable)"],
  ["ja", "+ 費用(返金なし)", "+ ネットワーク費用(返金なし)"],
  ["zh-CN", "+ 费用(不退还)", "+ 网络费用(不退还)"],
  ["ko", "+ 비용(환불 안 됨)", "+ 네트워크 비용(환불 안 됨)"],
] as const
const returnedFeeNames = [
  ["en", "+ Fee (part returned)", "+ Network costs (account rent is returned later)"],
  ["ja", "+ 費用(一部は戻る)", "+ ネットワーク費用(保管料は後で戻ります)"],
  ["zh-CN", "+ 费用(部分退还)", "+ 网络费用（账户租金稍后退还）"],
  ["ko", "+ 비용(일부 반환)", "+ 네트워크 비용(계정 보관료는 나중에 반환)"],
] as const

test("every draw control shows its price and the same refund policy as the panel in the first HTML", () => {
  for (const [rentReturns, names] of [
    [false, feeNames],
    [true, returnedFeeNames],
  ] as const)
    for (const [locale, short, panel] of names) {
      const page = { display: { ...display, locale }, rentReturns }
      const market = renderToStaticMarkup(<MarketPage {...page} />)
      expect(textOf(market.match(/<dl class="network-cost"><dt>(.*?)<\/dt>/)![1]!)).toBe(panel)
      for (const [id, html] of Object.entries({
        "market-draw-cost": renderToStaticMarkup(<MarketCatalog {...page} first={1} />),
        "profile-draw-cost": renderToStaticMarkup(<ProfilePage {...page} />),
        "bar-draw-cost": renderToStaticMarkup(<DrawBar {...page} />),
        "result-draw-cost-source": market,
      })) {
        // The result sheet names its own copy of the row for its button.
        if (id !== "result-draw-cost-source") expect(html).toContain(`aria-describedby="${id}"`)
        const row = html.slice(html.indexOf(`id="${id}"`))
        expect(row).toContain(sol(drawPrice()!))
        const labels = [...row.matchAll(/<span class="draw-cost-label">(.*?)<\/span><\/span>/g)]
        expect([id, locale, textOf(labels[id === "profile-draw-cost" ? 1 : 0]![1]!)]).toEqual([
          id,
          locale,
          short,
        ])
      }
    }
})

test("the row the result sheet copies is part of the page React hydrates", () => {
  const html = renderToStaticMarkup(<MarketPage display={display} rentReturns={false} />)
  expect(html).toContain('<div hidden=""><div id="result-draw-cost-source"')
  expect(html).not.toContain("<template")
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

test("a fee that cannot be read shows a dash and leaves its draw button as it was", async () => {
  const changes: string[] = []
  const button = {
    dataset: new Proxy({}, { set: (_, name) => (changes.push(String(name)), true) }),
    setAttribute: (name: string) => changes.push(name),
    removeAttribute: (name: string) => changes.push(name),
  }
  const shown: string[] = []
  const fee = {
    isConnected: true,
    closest: () => ({ id: "market-draw-cost" }),
    replaceChildren: (node: { text?: string }) => shown.push(node.text ?? "placeholder"),
  }
  const element = () => ({ dataset: {}, setAttribute() {}, append() {} })
  const page = {
    documentElement: { lang: "en" },
    querySelectorAll: () => [button],
    createElement: element,
    createTextNode: (text: string) => ({ text }),
    addEventListener() {},
    removeEventListener() {},
  }
  const names = ["document", "HTMLAnchorElement", "Node"] as const
  const descriptors = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name))
  const answer = spyOn(globalThis, "fetch").mockRejectedValue(new Error("No fee answer"))
  const left = new AbortController()
  try {
    // A failed read also drops a fee that an earlier test left in memory.
    await networkCost(false).catch(() => {})
    Object.assign(globalThis, { document: page, HTMLAnchorElement: class {}, Node: class {} })
    const mounted = mountDrawCost(
      { querySelector: () => fee } as unknown as HTMLElement,
      left.signal,
    )
    while (shown.length < 2) await Bun.sleep(1)
    left.abort()
    await mounted
    expect(shown).toEqual(["placeholder", "—"])
    expect(changes).toEqual([])
  } finally {
    left.abort()
    answer.mockRestore()
    names.forEach((name, index) => {
      const descriptor = descriptors[index]
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    })
  }
})

test("the coin's own page shows its cost in the first HTML and changes language whole", async () => {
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
