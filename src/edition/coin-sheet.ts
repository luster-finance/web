// The coin sheet: one design, its ten coins and, for the selected coin, who holds it and how it got there.
// It replaces the former /coins and /coins/NN pages; `/?coin=NN` (where /coins/NN redirects) opens it.
import { designOf, prizeOf, yen } from "../gacha/prizes.ts"
import { asset, designs } from "../inventory/v3.ts"
import { session } from "../privy.ts"
import { h, loads, pad2, short, when } from "../ui.ts"
import { assetBySerial } from "../v3/api.ts"
import { addressLink, errorBox, holder, loading, tierLabel, trait, txLink } from "../v3/view.ts"
import { openSheet } from "./sheet.ts"

const KIND: Record<string, string> = { create: "Minted", transfer: "Transferred", burn: "Burned" }

/** `serial` selects one coin; `live` is the set of serials still in the pool, when the page knows it. */
export function openCoin(serial: number, live?: ReadonlySet<number> | null) {
  const design = designOf(serial)
  const first = designs.indexOf(design) * 10 + 1
  const prize = prizeOf(serial)
  const detail = h("div", { className: "coin-detail", ariaLive: "polite" })
  const start = loads()
  const chips = Array.from({ length: 10 }, (_, i) => {
    const n = first + i
    return h(
      "button",
      {
        type: "button",
        className: "chip" + (live && !live.has(n) ? " gone" : ""),
        ariaPressed: "false",
        onclick: () => void select(n),
      },
      "#" + pad2(n),
    )
  })

  async function select(n: number): Promise<void> {
    const current = start()
    chips.forEach((chip, i) => chip.setAttribute("aria-pressed", String(first + i === n)))
    detail.replaceChildren(h("h3", {}, asset(n).name), loading("Reading the owner…"))
    try {
      const data = await assetBySerial(n)
      if (!current()) return
      const a = data.asset
      const state = holder(a, session().wallet?.address)
      const row = (label: string, value: Node | string | null | undefined) =>
        value == null || value === "" ? "" : h("div", {}, h("dt", {}, label), h("dd", {}, value))
      detail.replaceChildren(
        h("h3", {}, a.metadata?.name ?? a.name ?? asset(n).name),
        h("p", { className: "chip-status " + state.tone }, state.text),
        h(
          "dl",
          { className: "facts" },
          row("Owner", a.owner ? addressLink(a.owner) : "Not minted"),
          row("Asset", a.id ? addressLink(a.id) : null),
          row("Mint", trait(a.metadata, "Issuer")),
        ),
        data.history.length
          ? h(
              "ul",
              { className: "rows compact" },
              data.history
                .slice(0, 5)
                .map((e) =>
                  h(
                    "li",
                    {},
                    h(
                      "span",
                      { className: "grow" },
                      KIND[e.kind] ?? e.kind,
                      e.to ? ` to ${e.to === data.pool ? "the pool" : short(e.to)}` : "",
                    ),
                    h("time", {}, when(e.blockTime)),
                    txLink(e.signature, "Tx"),
                  ),
                ),
            )
          : "",
      )
    } catch (error) {
      if (current())
        detail.replaceChildren(
          h("h3", {}, asset(n).name),
          errorBox(error, () => void select(n)),
        )
    }
  }

  openSheet(design.name, [
    h(
      "div",
      { className: "coin-head", dataset: { tier: prize.tier } },
      h("img", {
        src: `/inventory/v3/images/${design.image}`,
        srcset: `/images/coins/${design.id}-320.webp 320w, /inventory/v3/images/${design.image} 600w`,
        sizes: "128px",
        alt: `${design.name}, illustrative photo of a fictional coin`,
        width: 320,
        height: 320,
      }),
      h(
        "div",
        {},
        tierLabel(prize.tier, prize.tierName),
        h("h2", {}, design.name),
        h("p", { className: "prize-value" }, h("b", {}, yen(prize.valueJpy)), " demo value"),
        h("p", { className: "fine" }, `${design.metal} ${design.denomination.toLowerCase()}`),
        h("p", { className: "fine" }, design.culture),
      ),
    ),
    h("div", { className: "chips", role: "group", ariaLabel: "Coins of this design" }, chips),
    detail,
  ])
  void select(serial)
}
