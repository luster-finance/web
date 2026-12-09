import { h, loads, lock, pad2, when } from "../ui.ts"
import { events, syncIfStale } from "../v3/api.ts"
import { errorBox, freshnessBar, loading, txLink } from "../v3/view.ts"

const KIND: Record<string, string> = {
  initialize: "Escrow created",
  seed: "Coins minted into escrow",
  request: "Draw requested",
  settle: "Coin handed over",
  transfer: "Coin transferred",
  burn: "Coin burned",
  unavailable: "Not retrievable from RPC",
  other: "Other",
}

export default function activity(main: HTMLElement) {
  const head = h(
    "section",
    { className: "intro" },
    h(
      "div",
      {},
      h("p", { className: "eyebrow" }, "ACTIVITY · EDITION V3"),
      h("h1", {}, "On-chain activity"),
      h(
        "p",
        { className: "lede" },
        "Every transaction the index has recorded for the escrow and the collection, newest first.",
      ),
    ),
  )
  const body = h("div", {}, loading("Reading the index…"))
  main.replaceChildren(head, body)
  let page = 1
  const start = loads()
  const go = (to: number): void => {
    page = to
    lock(body)
    void load()
  }
  async function load(): Promise<void> {
    const current = start()
    try {
      const data = await events({ page, limit: 25 })
      if (!current()) return
      // The last page can shrink away (or two quick clicks overshoot); go to the last page that exists.
      if (data.total && page > data.pages) return go(data.pages)
      syncIfStale(data.index, load)
      body.replaceChildren(
        freshnessBar(data.index, load),
        data.items.length
          ? h(
              "ol",
              { className: "rows" },
              data.items.map((e) =>
                h(
                  "li",
                  {},
                  h(
                    "span",
                    { className: "label-md " + (e.ok ? "" : "bad") },
                    e.ok || e.kind === "unavailable" ? (KIND[e.kind] ?? e.kind) : "Failed",
                  ),
                  h(
                    "span",
                    { className: "grow" },
                    e.serials.length
                      ? e.serials.length > 3
                        ? `${e.serials.length} coins (#${pad2(e.serials[0])}–#${pad2(e.serials.at(-1))})`
                        : e.serials.map((s) =>
                            h("a", { href: "/coins/" + pad2(s) }, "#" + pad2(s) + " "),
                          )
                      : "",
                  ),
                  h("span", { className: "data" }, "slot " + e.slot.toLocaleString("en-US")),
                  h("time", {}, when(e.blockTime)),
                  txLink(e.signature),
                ),
              ),
            )
          : h("div", { className: "empty" }, h("h2", {}, "No activity indexed yet")),
        h(
          "nav",
          { className: "pager" },
          h(
            "button",
            {
              type: "button",
              className: "btn-secondary small",
              disabled: page <= 1,
              onclick: () => go(page - 1),
            },
            "← Newer",
          ),
          h(
            "span",
            { className: "label-md" },
            `PAGE ${data.page} OF ${data.pages} · ${data.total} TRANSACTIONS`,
          ),
          h(
            "button",
            {
              type: "button",
              className: "btn-secondary small",
              disabled: page >= data.pages,
              onclick: () => go(page + 1),
            },
            "Older →",
          ),
        ),
      )
    } catch (error) {
      if (current()) body.replaceChildren(errorBox(error, load))
    }
  }
  void load()
}
