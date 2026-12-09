import { session } from "../privy.ts"
import { h } from "../ui.ts"
import { inventory, syncIfStale } from "../v3/api.ts"
import { coinCard, countsRow, errorBox, freshnessBar, loading } from "../v3/view.ts"

export default function home(main: HTMLElement) {
  const status = h("div"),
    stats = h("div")
  const preview = h("div", { className: "coin-grid" })
  const how = h(
    "section",
    { className: "method" },
    h(
      "div",
      {},
      h("p", { className: "eyebrow" }, "HOW IT WORKS"),
      h("h2", {}, "Minted first. Drawn whole."),
    ),
    h(
      "ol",
      { className: "how" },
      h(
        "li",
        {},
        h("b", {}, "Pre-minted. "),
        "All 100 Metaplex Core assets exist before anyone draws, owned by the escrow account of the Luster program.",
      ),
      h(
        "li",
        {},
        h("b", {}, "Random. "),
        "Your request asks ORAO VRF for randomness. The program picks a serial from the coins still in escrow.",
      ),
      h(
        "li",
        {},
        h("b", {}, "Transferred. "),
        "Settlement moves that exact asset to your wallet. The gallery, coin page and portfolio read the change from a live index.",
      ),
    ),
  )
  const gallery = h(
    "section",
    {},
    h(
      "div",
      { className: "section-head" },
      h("h2", {}, "From the gallery"),
      h("a", { className: "text-link", href: "/coins" }, "All 100 coins →"),
    ),
    preview,
  )

  async function load(): Promise<void> {
    try {
      const data = await inventory({ limit: 8, status: "all" })
      syncIfStale(data.index, load)
      status.replaceChildren(freshnessBar(data.index))
      stats.replaceChildren(countsRow(data.counts, data.index.pool))
      const me = session().wallet?.address
      preview.replaceChildren(
        ...(data.items.length
          ? data.items.map((item) => coinCard(item, me))
          : [h("p", { className: "muted" }, "The index has not seen the collection yet.")]),
      )
    } catch (error) {
      preview.replaceChildren(errorBox(error, load))
    }
  }
  main.replaceChildren(loading("Reading the index…"))
  void load().then(() => main.replaceChildren(status, stats, gallery, how))
}
