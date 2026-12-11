import { emit } from "../analytics/browser"
import { prizeOf } from "../gacha/prizes.ts"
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
import { h, loads, short, timeElement } from "../ui.ts"
import { assetBySerial } from "../v3/api.ts"
import type { Detail } from "../v3/types"
import { addressLink, errorBox, holder, tierLabel, txLink } from "../v3/view.ts"
import { coinPhotoProps, revealCoinPhoto } from "./coin-photo"
import { chartSkeleton, priceChart } from "./price-chart.ts"
import { openSheet } from "./sheet.ts"

const KIND: Record<string, string> = { create: "Minted", transfer: "Transferred", burn: "Burned" }
const TABS = ["Details", "Proof", "Activity"] as const
type Tab = (typeof TABS)[number]
const sk = (text: string) => h("span", { className: "sk" }, text)

/**
 * `onDraw` takes the visitor to the draw button on the Gacha page. Elsewhere the action links there.
 */
export function openCoin(
  serial: number,
  onDraw?: () => void,
  root?: HTMLElement,
  signal?: AbortSignal,
) {
  const coin = asset(serial)
  const name = coinDisplayName(coin)
  const prize = prizeOf(serial)
  const start = loads()
  let tab: Tab = "Details"
  let drawAfterClose = false
  const info =
    root?.querySelector<HTMLElement>(".coin-info") ?? h("div", { className: "coin-info" })

  function render() {
    const latest = start()
    const current = () =>
      latest() && !signal?.aborted && !!(root?.isConnected || sheet?.dialog.open)
    const status = info.querySelector(".chip-status") ?? h("p", { className: "chip-status" })
    status.className = "chip-status"
    status.replaceChildren(sk("In the pool"))
    const actions = h("div", { className: "coin-actions" })
    const chart = info.querySelector(".chart-slot") ?? h("div", { className: "chart-slot" })
    chart.replaceChildren(chartSkeleton())
    const panel = h("div", { className: "coin-panel", role: "tabpanel" })
    let detail: Detail | null = null,
      failed: unknown = null
    const tabs = TABS.map((name) =>
      h(
        "button",
        { type: "button", role: "tab", className: "tab", onclick: () => show(name) },
        name,
      ),
    )
    const tile = (label: string, value: Node | string) =>
      h("div", { className: "tile" }, h("dt", {}, label), h("dd", {}, value))

    const hasOwnership = (data: Detail) => !!data.index.indexedAt && data.asset.indexed !== false

    function show(next: Tab) {
      tab = next
      tabs.forEach((button, i) => button.setAttribute("aria-selected", String(TABS[i] === tab)))
      if (tab === "Details")
        return panel.replaceChildren(
          h(
            "dl",
            { className: "tiles" },
            tile("Metal", coin.metal),
            tile("Denomination", coin.denomination),
            tile("Style", coin.culture),
            tile("Period", coin.period),
            tile("Motif", coin.motif),
            tile("Mint", coin.issuer),
          ),
        )
      if (failed) return panel.replaceChildren(errorBox(failed, render))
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
                    : holder(a).text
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
            tile("Selection", "ORAO VRF, replayable"),
          ),
        )
      }
      panel.replaceChildren(
        !detail
          ? h(
              "ul",
              { className: "rows compact" },
              h("li", { className: "sk" }),
              h("li", { className: "sk" }),
            )
          : detail.history.length
            ? h(
                "ul",
                { className: "rows compact" },
                detail.history.map((e) =>
                  h(
                    "li",
                    {},
                    h(
                      "span",
                      { className: "grow" },
                      h(
                        "b",
                        {},
                        (KIND[e.kind] ?? e.kind) +
                          (e.to ? ` to ${e.to === detail!.pool ? "the pool" : short(e.to)}` : ""),
                      ),
                    ),
                    timeElement(e.blockTime),
                    txLink(e.signature, "Tx"),
                  ),
                ),
              )
            : h(
                "p",
                { className: "muted" },
                hasOwnership(detail)
                  ? "No transfers indexed yet."
                  : "Transfer history unavailable.",
              ),
      )
    }

    if (root) {
      info.querySelector(".tabs-row")?.remove()
      info.querySelector(".coin-panel")?.remove()
    } else {
      info.replaceChildren(
        h("div", { className: "coin-top" }, tierLabel(prize.tier, prize.tierName), status),
        h("h2", {}, name),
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
        actions,
        chart,
      )
    }
    info.append(h("div", { className: "tabs-row", role: "tablist" }, tabs), panel)
    show(tab)

    void priceHistory(serial).then((history) => {
      if (current()) chart.replaceChildren(priceChart(history))
    })
    assetBySerial(serial)
      .then((data) => {
        if (!current()) return
        detail = data
        const me = session().wallet?.address
        const known = hasOwnership(data)
        const state = known
          ? holder(data.asset, me)
          : { text: "Ownership unavailable", tone: "warn" }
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
        failed = error
        status.className = "chip-status warn"
        setText(status, "Holder unavailable")
        actions.replaceChildren()
        show(tab)
      })
  }

  let sheet: ReturnType<typeof openSheet> | undefined
  if (!root) {
    const image = h("img", coinPhotoProps(coin))
    const frame = h("div", { className: "coin-photo" }, image)
    revealCoinPhoto(frame, image)
    const view = h(
      "div",
      { className: "coin-view", dataset: { tier: prize.tier } },
      h("div", { className: "coin-media" }, frame),
      info,
    )
    sheet = openSheet(name, view, () => {
      if (drawAfterClose) onDraw?.()
    })
  }
  emit("coin_detail_open", {})
  render()
  return sheet ?? null
}
