import { displayYen, display, setText } from "../i18n/browser"
// The price chart of the coin detail: one step line (a price holds until the next sale), the gacha's declared
// value as a dashed reference, range toggles and a crosshair that reads out the price under the pointer.
import { message } from "../i18n/messages"
import {
  RANGES,
  money,
  pointAt,
  pointsInRange,
  summarize,
  type PriceHistory,
  type RangeId,
} from "../market/prices.ts"
import { h } from "../ui.ts"

const day = (seconds: number) =>
  new Date(seconds * 1000).toLocaleDateString(display().locale, { month: "short", day: "numeric" })
const signed = (change: number) =>
  `${change > 0 ? "+" : change < 0 ? "−" : ""}${Math.abs(change * 100).toFixed(1)}%`

/** A placeholder of the chart's exact size, shown until the history arrives. */
export const chartSkeleton = () => h("div", { className: "chart sk", ariaHidden: "true" })

export function priceChart(history: PriceHistory, now = Date.now()) {
  const yen = (value: number) =>
    history.currency === "JPY" ? displayYen(value) : money(value, history.currency)
  const declared = history.declared
  let range: RangeId = "30d"
  const price = h("b", {}),
    note = h("span", {})
  const plot = h("div", { className: "chart-plot" })
  const gutter = h("div", { className: "chart-gutter", ariaHidden: "true" })
  const from = h("span", {})
  const toggles = RANGES.map((r) =>
    h("button", { type: "button", className: "chip", onclick: () => draw(r.id) }, r.label),
  )
  const figure = h(
    "figure",
    { className: "chart" },
    h(
      "figcaption",
      { className: "chart-head" },
      h("p", { className: "chart-read", ariaLive: "off" }, price, note),
      h("div", { className: "chart-ranges", role: "group", ariaLabel: "Range" }, toggles),
    ),
    h("div", { className: "chart-body" }, plot, gutter),
    h(
      "p",
      { className: "chart-foot" },
      from,
      history.source === "index"
        ? ""
        : h("span", { className: "demo-tag" }, "Demo data, not real sales"),
      h("span", {}, "Today"),
    ),
  )

  function draw(next: RangeId) {
    range = next
    toggles.forEach((toggle, i) =>
      toggle.setAttribute("aria-pressed", String(RANGES[i].id === range)),
    )
    const points = pointsInRange(history, range, now)
    const stats = summarize(points)
    if (!stats) {
      price.textContent = declared == null ? "—" : yen(declared)
      setText(note, declared == null ? "No sales yet" : "gacha value · no sales yet")
      plot.replaceChildren(
        declared == null
          ? h("p", { className: "chart-empty" }, "The first sale starts the chart.")
          : h(
              "span",
              { className: "chart-ref", style: "top:50%" },
              h("em", {}, `Gacha value ${yen(declared)}`),
            ),
      )
      gutter.replaceChildren()
      from.textContent = ""
      figure.setAttribute("aria-label", "Price history: no sales yet.")
      plot.onpointermove = plot.onpointerleave = null
      return
    }
    const label = RANGES.find((r) => r.id === range)!.label
    const rest = () => {
      price.textContent = yen(stats.last)
      setText(note, `${signed(stats.change)} ${range === "all" ? "all time" : "in " + label}`)
    }
    rest()
    const t0 = points[0].time,
      t1 = points.at(-1)!.time
    const low = Math.min(stats.low, declared ?? stats.low),
      high = Math.max(stats.high, declared ?? stats.high)
    const pad = (high - low || high || 1) * 0.12
    const min = low - pad,
      max = high + pad
    const x = (time: number) => ((time - t0) / (t1 - t0 || 1)) * 100
    const y = (value: number) => (1 - (value - min) / (max - min)) * 100
    let line = `M0 ${y(points[0].price).toFixed(2)}`
    for (const point of points.slice(1))
      line += `H${x(point.time).toFixed(2)}V${y(point.price).toFixed(2)}`
    const cross = h("span", { className: "chart-cross", hidden: true }, h("i", {}))
    plot.innerHTML =
      `<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">` +
      `<path class="chart-area" d="${line}V100H0Z"/><path class="chart-line" d="${line}"/></svg>`
    plot.append(
      declared == null
        ? ""
        : h(
            "span",
            { className: "chart-ref", style: `top:${y(declared).toFixed(2)}%` },
            h("em", {}, `Gacha value ${yen(declared)}`),
          ),
      h("span", { className: "chart-end", style: `top:${y(stats.last).toFixed(2)}%` }),
      cross,
    )
    gutter.replaceChildren(
      h("span", { style: `top:${y(stats.high).toFixed(2)}%` }, yen(stats.high)),
      stats.low === stats.high
        ? ""
        : h("span", { style: `top:${y(stats.low).toFixed(2)}%` }, yen(stats.low)),
    )
    from.textContent = day(t0)
    figure.setAttribute(
      "aria-label",
      message(
        `Price history, ${range === "all" ? "all time" : label}: latest ${yen(stats.last)}, low ${yen(stats.low)}, high ${yen(stats.high)}${declared == null ? "" : `, gacha value ${yen(declared)}`}.`,
        display().locale,
      ) +
        (history.source === "index"
          ? ""
          : " " + message("Demo data, not real sales", display().locale) + "."),
    )
    plot.onpointermove = (event) => {
      const box = plot.getBoundingClientRect()
      const part = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width))
      const time = t0 + part * (t1 - t0)
      const at = pointAt(points, time)
      cross.hidden = false
      cross.style.left = `${part * 100}%`
      cross.querySelector("i")!.style.top = `${y(at.price)}%`
      price.textContent = yen(at.price)
      note.textContent = day(time)
    }
    plot.onpointerleave = () => {
      cross.hidden = true
      rest()
    }
  }
  draw(range)
  return figure
}
