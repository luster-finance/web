import { designOf, prizeOf } from "../gacha/prizes.ts"
// The coin detail. Hierarchy, top to bottom: the coin itself (large image), what it is (tier, name), what it is
// worth and who holds it, one action, the price chart, then everything else behind three tabs. It opens as a
// sheet on Market and Profile; `/?coin=NN` (where the published `/coins/NN` redirects) opens it directly.
//
// What is known without a request (name, tier, traits, demo price) renders at once. What the index must answer
// (holder, proof, activity) and the price history arrive into placeholders of the final size.
import { displayYen as yen, display, setText } from "../i18n/browser"
import { asset, designs } from "../inventory/v3.ts"
import { MARKETPLACE_ENABLED, priceHistory } from "../market/prices.ts"
import { session } from "../privy.ts"
import { h, loads, pad2, short, timeElement } from "../ui.ts"
import { assetBySerial } from "../v3/api.ts"
import type { Detail } from "../v3/types"
import { addressLink, errorBox, holder, indexTime, tierLabel, txLink } from "../v3/view.ts"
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
export function openCoin(serial: number, live?: ReadonlySet<number> | null, onDraw?: () => void) {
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
    const status = h("p", { className: "chip-status" }, sk("Checking holder"))
    const updated = h("p", { className: "coin-updated fine" })
    const actions = h(
      "div",
      { className: "coin-actions" },
      h("span", { className: "sk sk-button" }),
    )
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
              a
                ? !detail?.index.indexedAt || a.indexed === false
                  ? "Unavailable"
                  : a.owner
                    ? addressLink(a.owner)
                    : "Not minted"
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
                      h("b", {}, KIND[e.kind] ?? e.kind),
                      e.to ? ` to ${e.to === detail!.pool ? "the pool" : short(e.to)}` : "",
                    ),
                    timeElement(e.blockTime),
                    txLink(e.signature, "Tx"),
                  ),
                ),
              )
            : h("p", { className: "muted" }, "No transfers indexed yet."),
      )
    }

    info.replaceChildren(
      h("div", { className: "coin-top" }, tierLabel(prize.tier, prize.tierName), status),
      updated,
      h("h2", {}, coin.name),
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
        h("b", {}, yen(prize.valueJpy)),
        h("span", {}, "gacha value, demo"),
      ),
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
        if (!data.index.indexedAt || data.asset.indexed === false) {
          status.className = "chip-status warn"
          setText(status, "Holder unavailable")
          actions.replaceChildren()
          show(tab)
          return
        }
        const state = holder(data.asset, me)
        status.className = "chip-status " + state.tone
        setText(status, state.text)
        updated.replaceChildren(indexTime(data.index))
        const button = (label: string, primary = false) =>
          h(
            "button",
            {
              type: "button",
              className: "btn " + (primary ? "btn-primary" : "btn-secondary"),
              disabled: !MARKETPLACE_ENABLED,
            },
            label,
          )
        if (data.asset.inEscrow)
          actions.replaceChildren(
            onDraw
              ? h(
                  "button",
                  {
                    type: "button",
                    className: "btn btn-primary",
                    onclick: () => {
                      sheet.close()
                      onDraw()
                    },
                  },
                  "Draw for a chance",
                )
              : h("a", { className: "btn btn-primary", href: "/" }, "Draw for a chance"),
          )
        // The marketplace slot (LUS-49). The buttons stay disabled until buying, offers and listings exist.
        else
          actions.replaceChildren(
            ...(me && data.asset.owner === me
              ? [button("List for sale", true)]
              : [button("Buy now", true), button("Make offer")]),
            MARKETPLACE_ENABLED ? "" : h("small", {}, "Trading opens soon"),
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

  const sheet = openSheet(
    design.name,
    h(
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
        h("div", { className: "chips", role: "group", ariaLabel: "Coins of this design" }, chips),
      ),
      info,
    ),
  )
  sheet.dialog.classList.add("wide")
  select(serial)
}
