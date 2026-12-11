import { emit } from "../analytics/browser"
import { designOf, prizeOf } from "../gacha/prizes.ts"
// The coin detail. Hierarchy, top to bottom: the coin itself (large image), what it is (tier, name), what it is
// worth and who holds it, one action, the price chart, then everything else behind three tabs. It opens as a
// sheet on Market and Profile; `/?coin=NN` (where the published `/coins/NN` redirects) opens it directly.
//
// What is known without a request (name, tier, traits, demo price) renders at once. What the index must answer
// (holder, proof, activity) and the price history arrive into placeholders of the final size.
import { displayYen as yen, display, setText } from "../i18n/browser"
import { asset, designs } from "../inventory/v3.ts"
import { priceHistory } from "../market/prices.ts"
import { session } from "../privy.ts"
import { h, loads, pad2, short, timeElement } from "../ui.ts"
import { assetBySerial } from "../v3/api.ts"
import type { Detail } from "../v3/types"
import { addressLink, errorBox, holder, tierLabel, txLink } from "../v3/view.ts"
import { freeDrawLabel } from "./draw-label"
import { chartSkeleton, priceChart } from "./price-chart.ts"
import { openSheet } from "./sheet.ts"

const KIND: Record<string, string> = { create: "Minted", transfer: "Transferred", burn: "Burned" }
const TABS = ["Details", "Proof", "Activity"] as const
type Tab = (typeof TABS)[number]
const sk = (text: string) => h("span", { className: "sk" }, text)

/**
 * `serial` selects one coin; `live` is the set of serials still in the pool, when the page knows it. `onDraw`
 * takes the visitor to the draw button (Market passes it; elsewhere the action is a link to Market).
 */
export function openCoin(
  serial: number,
  live?: ReadonlySet<number> | null,
  onDraw?: () => void,
  root?: HTMLElement,
) {
  const design = designOf(serial)
  const first = designs.indexOf(design) * 10 + 1
  const start = loads()
  let tab: Tab = "Details"
  const info = h("div", { className: "coin-info" })
  const chips = Array.from({ length: 10 }, (_, i) => {
    const n = first + i
    return h(
      "button",
      {
        type: "button",
        className: "chip" + (live && !live.has(n) ? " gone" : ""),
        ariaPressed: "false",
        ariaLabel: `Coin ${pad2(n)}`,
        onclick: () => select(n),
      },
      pad2(n),
    )
  })

  function select(n: number) {
    const current = start()
    const coin = asset(n),
      prize = prizeOf(n)
    chips.forEach((chip, i) => chip.setAttribute("aria-pressed", String(first + i === n)))
    const status = h("p", { className: "chip-status" }, sk("In the pool"))
    const actions = h("div", { className: "coin-actions" })
    const chart = h("div", { className: "chart-slot" }, chartSkeleton())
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
      if (failed) return panel.replaceChildren(errorBox(failed, () => select(n)))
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
                  ? h("a", { className: "ext", href: a.uri }, `${pad2(n)}.json`)
                  : "—"
                : sk("00.json"),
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

    info.replaceChildren(
      h("div", { className: "coin-top" }, tierLabel(prize.tier, prize.tierName), status),
      h(root ? "h1" : "h2", {}, coin.name),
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
      ...(root
        ? [
            h(
              "div",
              { className: "pack-link" },
              h("img", { src: "/gacha/pack.webp", width: 40, height: 54, alt: "" }),
              h("b", {}, "Demo Edition"),
              h(
                "a",
                { className: "btn btn-primary", href: "/", dataset: { freeDraw: "" } },
                session().authenticated ? freeDrawLabel() : "Sign in to draw",
              ),
            ),
          ]
        : []),
      actions,
      chart,
      h("div", { className: "tabs-row", role: "tablist" }, tabs),
      panel,
    )
    show(tab)

    void priceHistory(n).then((history) => {
      if (current()) chart.replaceChildren(priceChart(history))
    })
    assetBySerial(n)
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
                      sheet?.close()
                      onDraw()
                    },
                  },
                  "Draw for a chance",
                )
              : h("a", { className: "btn btn-primary", href: "/" }, "Draw for a chance"),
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

  const view = h(
    "div",
    { className: "coin-view", dataset: { tier: prizeOf(serial).tier } },
    h(
      "div",
      { className: "coin-media" },
      h(
        "div",
        { className: "coin-photo" },
        h("img", {
          src: `/inventory/v3/images/${design.image}`,
          srcset: `/images/coins/${design.id}-320.webp 320w, /inventory/v3/images/${design.image} 600w`,
          sizes: "(max-width: 767px) 240px, 360px",
          alt: `${design.name}, illustrative photo of a fictional coin`,
          width: 600,
          height: 600,
        }),
      ),
      root
        ? ""
        : h("div", { className: "chips", role: "group", ariaLabel: "Coins of this design" }, chips),
    ),
    info,
  )
  const sheet = root ? null : openSheet(design.name, view)
  root?.replaceChildren(view)
  emit("coin_detail_open", {})
  sheet?.dialog.classList.add("wide")
  select(serial)
}
