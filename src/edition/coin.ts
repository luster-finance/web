import { prizeOf, yen } from "../gacha/prizes.ts"
import { session } from "../privy.ts"
import { h, pad2, short, when } from "../ui.ts"
import { assetBySerial, syncIfStale } from "../v3/api.ts"
import {
  addressLink,
  coinImage,
  errorBox,
  freshnessBar,
  holder,
  loading,
  tierLabel,
  trait,
  txLink,
} from "../v3/view.ts"

const KIND: Record<string, string> = {
  create: "Minted into escrow",
  transfer: "Transferred",
  burn: "Burned",
}

export default function coin(main: HTMLElement, { serial }: { serial: number }) {
  const back = h("a", { className: "back", href: "/coins" }, "← Gallery")
  const body = h("div", {}, loading("Reading the index…"))
  main.replaceChildren(back, body)
  if (!(serial >= 1 && serial <= 100))
    return body.replaceChildren(
      h(
        "div",
        { className: "empty" },
        h("h1", {}, "No coin with that serial"),
        h("p", {}, "Edition V3 has serials 01 to 100."),
      ),
    )

  async function load(): Promise<void> {
    try {
      const data = await assetBySerial(serial)
      syncIfStale(data.index, load)
      const a = data.asset,
        m = a.metadata
      document.title = (m?.name ?? `Coin #${pad2(serial)}`) + " · Luster Devnet"
      const state = holder(a, session().wallet?.address)
      const prize = prizeOf(serial)
      const row = (label: string, value: Node | string | null | undefined) =>
        value == null || value === "" ? "" : h("div", {}, h("dt", {}, label), h("dd", {}, value))
      body.replaceChildren(
        freshnessBar(data.index, load),
        h(
          "article",
          { className: "detail" },
          h(
            "div",
            { className: "plate" },
            h("span", { className: "label-status specimen" }, `ILLUSTRATIVE · #${pad2(serial)}`),
            coinImage(a, "large"),
          ),
          h(
            "div",
            { className: "details" },
            h(
              "p",
              { className: "eyebrow" },
              `EDITION V3 · ${trait(m, "Design")?.toUpperCase() ?? "METADATA PENDING"}`,
            ),
            h("h1", {}, m?.name ?? a.name ?? `Serial ${pad2(serial)}`),
            h("p", { className: "chip-status " + state.tone }, state.text),
            m?.description
              ? h("p", {}, m.description)
              : h(
                  "p",
                  { className: "muted" },
                  a.metadataError
                    ? "Metadata could not be read: " + a.metadataError
                    : "Metadata has not been indexed yet.",
                ),
            h(
              "dl",
              { className: "facts" },
              row("Tier", h("span", {}, tierLabel(prize.tier, prize.tierName), " · demo data")),
              row("Demo value", yen(prize.valueJpy)),
              ...["Issuer", "Culture", "Period", "Denomination", "Metal", "Motif", "Status"].map(
                (t) => row(t, trait(m, t)),
              ),
            ),
            h("h2", { className: "h-sm" }, "On chain"),
            h(
              "dl",
              { className: "facts" },
              row("Asset ID", a.id ? addressLink(a.id, a.id) : null),
              row(
                "Owner",
                a.owner
                  ? h("span", {}, addressLink(a.owner), a.inEscrow ? " (escrow)" : "")
                  : "Not minted",
              ),
              row("Collection", a.collection ? addressLink(a.collection) : null),
              row("Escrow", addressLink(data.pool)),
              row(
                "Metadata",
                a.uri
                  ? h("a", { className: "ext", href: a.uri }, a.uri.replace("https://", ""))
                  : null,
              ),
              row("Index slot", a.updatedSlot?.toLocaleString("en-US")),
            ),
            a.inEscrow
              ? h(
                  "a",
                  { className: "btn-primary", href: "/draw" },
                  "Draw for a chance at this coin",
                )
              : "",
          ),
        ),
        h(
          "section",
          { className: "history", ariaLabelledby: "history-title" },
          h("h2", { id: "history-title", className: "h-sm" }, "Ownership history"),
          data.history.length
            ? h(
                "ol",
                { className: "rows" },
                data.history.map((e) =>
                  h(
                    "li",
                    {},
                    h("span", { className: "label-md" }, KIND[e.kind] ?? e.kind),
                    h(
                      "span",
                      { className: "grow" },
                      e.from ? short(e.from) + " → " : "",
                      e.to ? short(e.to) : "",
                      e.to === data.pool ? " (escrow)" : "",
                    ),
                    h("time", {}, when(e.blockTime)),
                    txLink(e.signature),
                  ),
                ),
              )
            : h("p", { className: "muted" }, "No indexed transfers yet."),
        ),
      )
    } catch (error) {
      body.replaceChildren(errorBox(error, load))
    }
  }
  void load()
}
