import { emit } from "../analytics/browser"
import { prizeOf } from "../gacha/prizes.ts"
import { proofLimits } from "../gacha/purchase-view"
// The coin detail. Hierarchy, top to bottom: the coin itself (large image), what it is (tier, name), what it is
// worth and who holds it, one action, the price chart, then everything else behind three tabs. It opens as a
// sheet from Recent pulls, Profile and legacy `/?coin=NN` links. `/coins/NN` renders the same detail inline.
//
// What is known without a request (name, tier, traits, demo price) renders at once. What the index must answer
// (holder, proof, activity) and the price history arrive into placeholders of the final size.
import { displayYen as yen, display, setText } from "../i18n/browser"
import { asset, coinDisplayName } from "../inventory/v3.ts"
import { priceHistory } from "../market/prices.ts"
import { session } from "../privy.ts"
import { h, loads } from "../ui.ts"
import { assetBySerial, IndexError } from "../v3/api.ts"
import type { Detail } from "../v3/types"
import { addressLink, errorBox, holder, tierLabel, wasDrawn } from "../v3/view.ts"
import { coinActivity, type ActivityFilters } from "./coin-activity"
import { coinDetails, coinTabs } from "./coin-details.ts"
import { coinPhotoProps, revealCoinPhoto } from "./coin-photo"
import { chartSkeleton, priceChart } from "./price-chart.ts"
import { openSheet } from "./sheet.ts"

type Tab = (typeof coinTabs)[number]
const sk = (text: string) => h("span", { className: "sk" }, text)

/**
 * `onDraw` takes the visitor to the draw button on the Gacha page. Elsewhere the action links there.
 */
export function openCoin(
  serial: number,
  onDraw?: () => void,
  root?: HTMLElement,
  signal?: AbortSignal,
  opener?: HTMLElement,
) {
  const coin = asset(serial)
  const name = coinDisplayName(coin)
  const prize = prizeOf(serial)
  const start = loads()
  let tab: Tab =
    import.meta.env.MODE === "design-review" && new URLSearchParams(location.search).has("activity")
      ? "Activity"
      : "Details"
  let drawAfterClose = false
  const activityFilters: ActivityFilters = { oldestFirst: false, kinds: [] }
  let disposeActivity: (() => void) | undefined
  let chartLife = new AbortController()
  const info =
    root?.querySelector<HTMLElement>(".coin-info") ?? h("div", { className: "coin-info" })

  const actions = h("div")

  function render() {
    disposeActivity?.()
    disposeActivity = undefined
    chartLife.abort()
    chartLife = new AbortController()
    const { signal: chartSignal } = chartLife
    const latest = start()
    const current = () =>
      latest() && !signal?.aborted && !!(root?.isConnected || sheet?.dialog.open)
    const status = info.querySelector(".chip-status") ?? h("p", { className: "chip-status" })
    status.className = "chip-status"
    status.replaceChildren(sk("In the pool"))
    actions.replaceChildren()
    const chart = info.querySelector(".chart-slot") ?? h("div", { className: "chart-slot" })
    chart.replaceChildren(chartSkeleton())
    const panel =
      info.querySelector(".coin-panel") ?? h("div", { className: "coin-panel", role: "tabpanel" })
    let detail: Detail | null = null
    let failure: "unavailable" | "not-found" | null = null
    // On `/coins/NN` these are the server's own buttons, so focus and a press that began before this module survive.
    const row =
      info.querySelector(".tabs-row") ??
      h(
        "div",
        { className: "tabs-row", role: "tablist" },
        coinTabs.map((name) =>
          h("button", { type: "button", role: "tab", className: "tab" }, name),
        ),
      )
    const tabs = [...row.querySelectorAll("button")]
    for (const [i, name] of coinTabs.entries()) {
      tabs[i]!.onclick = () => show(name)
      tabs[i]!.removeAttribute("aria-disabled")
    }
    const tile = (label: string, value: Node | string) =>
      h("div", { className: "tile" }, h("dt", {}, label), h("dd", {}, value))

    const hasOwnership = (data: Detail) => !!data.index.indexedAt && data.asset.indexed !== false

    function show(next: Tab) {
      disposeActivity?.()
      disposeActivity = undefined
      tab = next
      tabs.forEach((button, i) => button.setAttribute("aria-selected", String(coinTabs[i] === tab)))
      if (tab === "Details")
        return panel.replaceChildren(
          h(
            "dl",
            { className: "tiles" },
            coinDetails(coin).map(([label, value]) => tile(label, value)),
          ),
        )
      if (tab === "Activity") {
        const activity = coinActivity({
          serial,
          detail,
          failed: failure !== null,
          me: session().wallet.account?.address,
          retry: render,
          filters: activityFilters,
        })
        disposeActivity = activity.dispose
        return panel.replaceChildren(activity.node)
      }
      if (failure) return panel.replaceChildren(errorBox(render, failure === "not-found"))
      if (tab === "Proof") {
        const a = detail?.asset
        return panel.replaceChildren(
          h(
            "dl",
            { className: "tiles" },
            tile(
              "Holder",
              detail && a
                ? hasOwnership(detail)
                  ? a.owner
                    ? addressLink(a.owner)
                    : holder(detail).text
                  : "Ownership unavailable"
                : sk("0000…0000"),
            ),
            tile("Asset", a ? (a.id ? addressLink(a.id) : "—") : sk("0000…0000")),
            tile(
              "Collection",
              a ? (a.collection ? addressLink(a.collection) : "—") : sk("0000…0000"),
            ),
            tile("Prize pool", detail ? addressLink(detail.pool) : sk("0000…0000")),
            tile(
              "Metadata",
              a
                ? a.uri
                  ? h("a", { className: "ext", href: a.uri }, "View metadata")
                  : "—"
                : h("span", { className: "sk", ariaHidden: true }, "00.json"),
            ),
            // How a coin was selected is only true of one that a draw delivered. A failed read says nothing.
            detail && wasDrawn(detail) && tile("Selection", "Luster VRF, verifiable"),
          ),
          h(
            "p",
            { className: "proof-limits" },
            proofLimits(!!document.documentElement.dataset.rentReturns),
          ),
        )
      }
    }

    if (!root)
      info.replaceChildren(
        h("div", { className: "coin-top" }, tierLabel(prize.tier, prize.tierName), status),
        h(
          "p",
          { className: "coin-kind" },
          coin.metal,
          " ",
          display().locale === "en" ? coin.denomination.toLowerCase() : coin.denomination,
        ),
        h(
          "p",
          { className: "coin-price" },
          h("b", { dataset: { jpy: String(prize.valueJpy) } }, yen(prize.valueJpy)),
          h("span", {}, "gacha value, demo"),
        ),
        chart,
        row,
        panel,
      )
    show(tab)

    void priceHistory(serial).then((history) => {
      if (current()) chart.replaceChildren(priceChart(history, chartSignal))
    })
    assetBySerial(serial)
      .then((data) => {
        if (!current()) return
        detail = data
        const me = session().wallet.account?.address
        const known = hasOwnership(data)
        const state = known ? holder(data, me) : { text: "Ownership unavailable", tone: "warn" }
        status.className = "chip-status " + state.tone
        setText(status, state.text)
        if (!root && known && data.asset.inEscrow)
          actions.replaceChildren(
            onDraw
              ? h(
                  "button",
                  {
                    type: "button",
                    className: "btn btn-primary",
                    onclick: () => {
                      drawAfterClose = true
                      sheet?.close()
                    },
                  },
                  "Draw now",
                )
              : h("a", { className: "btn btn-primary", href: "/" }, "Draw now"),
          )
        show(tab)
      })
      .catch((error: unknown) => {
        if (!current()) return
        failure = error instanceof IndexError && error.status === 404 ? "not-found" : "unavailable"
        status.className = "chip-status warn"
        setText(status, "Holder unavailable")
        actions.replaceChildren()
        show(tab)
      })
  }

  let sheet: ReturnType<typeof openSheet> | undefined
  if (root) {
    signal?.addEventListener(
      "abort",
      () => {
        disposeActivity?.()
        chartLife.abort()
      },
      { once: true },
    )
  } else {
    const image = h("img", coinPhotoProps(coin))
    const frame = h("div", { className: "coin-photo" }, image)
    revealCoinPhoto(frame, image)
    const view = h(
      "div",
      { className: "coin-view", dataset: { tier: prize.tier } },
      h("div", { className: "coin-media" }, frame),
      info,
    )
    sheet = openSheet(name, view, {
      title: name,
      actions,
      opener,
      onClose() {
        start()
        disposeActivity?.()
        chartLife.abort()
        if (drawAfterClose && !signal?.aborted) onDraw?.()
      },
    })
  }
  emit("coin_detail_open", {})
  render()
  return sheet ?? null
}
