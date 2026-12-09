import { session } from "../privy.ts"
import { h } from "../ui.ts"
import { inventory, syncIfStale } from "../v3/api.ts"
import { coinCard, countsRow, errorBox, freshnessBar, loading } from "../v3/view.ts"

export default function home(main: HTMLElement) {
  const hero = h(
    "section",
    { className: "hero" },
    h(
      "div",
      {},
      h("p", { className: "eyebrow" }, "LUSTER · EDITION V3 · SOLANA DEVNET"),
      h("h1", { className: "display" }, "One coin per draw."),
      h(
        "p",
        { className: "lede" },
        "100 fictional coins were minted in advance and placed in escrow. A draw hands you one of those original assets, picked by verifiable randomness. Sign in with Privy and try it with Devnet test tokens.",
      ),
      h(
        "div",
        { className: "actions" },
        h("a", { className: "btn-primary", href: "/draw" }, "Draw a coin"),
        h("a", { className: "btn-secondary", href: "/coins" }, "Browse all 100"),
      ),
    ),
    h(
      "div",
      { className: "hero-coin" },
      h("img", {
        src: "/inventory/v3/images/owl.webp",
        alt: "Illustrative photo of the fictional Owl coin",
        width: 420,
        height: 420,
      }),
    ),
  )
  const status = h("div"),
    stats = h("div")
  const preview = h("div", { className: "coin-grid" }, loading("Reading the index…"))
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
  main.replaceChildren(
    hero,
    status,
    stats,
    h(
      "section",
      {},
      h(
        "div",
        { className: "section-head" },
        h("h2", {}, "From the gallery"),
        h("a", { className: "text-link", href: "/coins" }, "All 100 coins →"),
      ),
      preview,
    ),
    how,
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
  void load()
}
