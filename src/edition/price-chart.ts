import { displayYen as yen, display, setText, textNode } from "../i18n/browser"
// The price chart of the coin detail: one step line (a price holds until the next sale), the gacha's declared
// value as a dashed reference, range toggles and a crosshair that reads out the price under the pointer.
import { message } from "../i18n/messages"
import {
  RANGES,
  pointAt,
  pointsInRange,
  summarize,
  type PriceHistory,
  type RangeId,
} from "../market/prices.ts"
import { h, priceTrend } from "../ui.ts"

import "./price-chart.css"

const day = (seconds: number) =>
  new Date(seconds * 1000).toLocaleDateString(display().locale, { month: "short", day: "numeric" })

/** A placeholder of the chart's exact size, shown until the history arrives. */
export const chartSkeleton = () => h("div", { className: "chart sk", ariaHidden: "true" })

/** Follows the chosen language and currency until `signal` aborts. */
export function priceChart(history: PriceHistory, signal: AbortSignal, now = Date.now()) {
  let range: RangeId = "30d"
  // Writes the words and prices again over the drawing that is already there.
  let relabel = () => {}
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
      price.textContent = "—"
      setText(note, "No sales yet")
      plot.replaceChildren()
      gutter.replaceChildren()
      relabel = () => {}
      return
    }
    const label = RANGES.find((r) => r.id === range)!.label
    // What the pointer is on, if anything.
    let pointed: { priceJpy: number; time: number } | null = null
    const read = () => {
      if (pointed) {
        price.textContent = yen(pointed.priceJpy)
        note.textContent = day(pointed.time)
        return
      }
      price.textContent = yen(stats.last)
      note.replaceChildren(
        priceTrend(stats.change * 100),
        " ",
        textNode(range === "all" ? "all time" : `in ${label}`),
      )
    }
    const t0 = points[0].time,
      t1 = points.at(-1)!.time
    const low = Math.min(stats.low, history.declaredJpy),
      high = Math.max(stats.high, history.declaredJpy)
    const pad = (high - low || high || 1) * 0.12
    const min = low - pad,
      max = high + pad
    const x = (time: number) => ((time - t0) / (t1 - t0 || 1)) * 100
    const y = (value: number) => (1 - (value - min) / (max - min)) * 100
    let line = `M0 ${y(points[0].priceJpy).toFixed(2)}`
    for (const point of points.slice(1))
      line += `H${x(point.time).toFixed(2)}V${y(point.priceJpy).toFixed(2)}`
    const reference = h("em", {})
    const highest = h("span", { style: `top:${y(stats.high).toFixed(2)}%` })
    const lowest = h("span", { style: `top:${y(stats.low).toFixed(2)}%` })
    const cross = h("span", { className: "chart-cross", hidden: true }, h("i", {}))
    plot.innerHTML =
      `<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">` +
      `<path class="chart-area" d="${line}V100H0Z"/><path class="chart-line" d="${line}"/></svg>`
    plot.append(
      h(
        "span",
        { className: "chart-ref", style: `top:${y(history.declaredJpy).toFixed(2)}%` },
        reference,
      ),
      h("span", { className: "chart-end", style: `top:${y(stats.last).toFixed(2)}%` }),
      cross,
    )
    gutter.replaceChildren(highest, stats.low === stats.high ? "" : lowest)
    relabel = () => {
      read()
      setText(reference, `Gacha value ${yen(history.declaredJpy)}`)
      highest.textContent = yen(stats.high)
      lowest.textContent = yen(stats.low)
      from.textContent = day(t0)
      figure.setAttribute(
        "aria-label",
        message(
          `Price history, ${range === "all" ? "all time" : label}: latest ${yen(stats.last)}, low ${yen(stats.low)}, high ${yen(stats.high)}, gacha value ${yen(history.declaredJpy)}.`,
          display().locale,
        ) +
          (history.source === "index"
            ? ""
            : " " + message("Demo data, not real sales", display().locale) + "."),
      )
    }
    relabel()
    plot.onpointermove = (event) => {
      const box = plot.getBoundingClientRect()
      const part = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width))
      const time = t0 + part * (t1 - t0)
      const at = pointAt(points, time)
      cross.hidden = false
      cross.style.left = `${part * 100}%`
      cross.querySelector("i")!.style.top = `${y(at.priceJpy)}%`
      pointed = { priceJpy: at.priceJpy, time }
      read()
    }
    plot.onpointerleave = () => {
      cross.hidden = true
      pointed = null
      read()
    }
  }
  draw(range)
  document.addEventListener("luster-display", () => relabel(), { signal })
  return figure
}
