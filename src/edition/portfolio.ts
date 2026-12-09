import { onSession, signIn } from "../privy.ts"
import { h, loads, lock, pad2 } from "../ui.ts"
import { inventory, syncIfStale } from "../v3/api.ts"
import { addressLink, coinCard, errorBox, freshnessBar, loading, txLink } from "../v3/view.ts"

export default function portfolio(main: HTMLElement) {
  const head = h(
    "section",
    { className: "intro" },
    h(
      "div",
      {},
      h("p", { className: "eyebrow" }, "PORTFOLIO · EDITION V3"),
      h("h1", {}, "Your coins"),
      h(
        "p",
        { className: "lede" },
        "Every Edition V3 coin your wallet owns right now, according to the live index of the collection. Coins you received and later sent away do not appear here.",
      ),
    ),
  )
  const body = h("div")
  main.replaceChildren(head, body)
  let address: string | null = null,
    page = 1
  const start = loads()
  const go = (to: number): void => {
    page = to
    lock(body)
    void load()
  }

  async function load(): Promise<void> {
    // Bound to the wallet and page it was started for; a sign-out, wallet switch or newer page drops it.
    const current = start()
    const wallet = address
    if (!wallet) return
    body.replaceChildren(loading("Reading the index…"))
    try {
      const data = await inventory({ owner: wallet, page, limit: 20 })
      if (!current() || wallet !== address) return
      // A transfer can remove the current page; show the last page that still exists rather than "No coins yet".
      if (data.total && page > data.pages) return go(data.pages)
      syncIfStale(data.index, load)
      const draws = (() => {
        try {
          return (
            JSON.parse(
              localStorage.getItem(
                Object.keys(localStorage).find(
                  (k) => k.startsWith("luster-v3:") && k.endsWith(wallet),
                ) ?? "",
              ) ?? "null",
            )?.draws ?? []
          )
        } catch {
          return []
        }
      })()
      body.replaceChildren(
        freshnessBar(data.index, load),
        h(
          "p",
          { className: "wallet-line" },
          h("span", { className: "label-md" }, "WALLET"),
          " ",
          addressLink(wallet, wallet),
          ` · ${data.total} coin${data.total === 1 ? "" : "s"}`,
        ),
        data.items.length
          ? h(
              "div",
              { className: "coin-grid" },
              data.items.map((item) => coinCard(item, address)),
            )
          : h(
              "div",
              { className: "empty" },
              h("h2", {}, "No coins yet"),
              h("p", {}, "Draw one and it appears here once the index records the transfer."),
              h("a", { className: "btn-primary", href: "/draw" }, "Draw a coin"),
            ),
        data.pages > 1
          ? h(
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
                "← Previous",
              ),
              h("span", { className: "label-md" }, `PAGE ${page} OF ${data.pages}`),
              h(
                "button",
                {
                  type: "button",
                  className: "btn-secondary small",
                  disabled: page >= data.pages,
                  onclick: () => go(page + 1),
                },
                "Next →",
              ),
            )
          : "",
        draws.length
          ? h(
              "section",
              { className: "history" },
              h("h2", { className: "h-sm" }, "Draws from this browser"),
              h(
                "ol",
                { className: "rows" },
                draws.map(
                  (d: { serial: number; name: string; requestSig?: string; settleSig?: string }) =>
                    h(
                      "li",
                      {},
                      h("span", { className: "label-md" }, "#" + pad2(d.serial)),
                      h("a", { className: "grow", href: "/coins/" + pad2(d.serial) }, d.name),
                      d.requestSig ? txLink(d.requestSig, "request") : "",
                      d.settleSig ? txLink(d.settleSig, "hand-over") : "",
                    ),
                ),
              ),
            )
          : "",
      )
    } catch (error) {
      if (current() && wallet === address) body.replaceChildren(errorBox(error, load))
    }
  }

  onSession((s) => {
    if (!s.ready) return body.replaceChildren(loading("Loading sign-in…"))
    if (!s.authenticated) {
      address = null
      start()
      return body.replaceChildren(
        h(
          "div",
          { className: "empty" },
          h("h2", {}, "Sign in to see your coins"),
          h(
            "button",
            { type: "button", className: "btn-primary", onclick: () => signIn().catch(() => {}) },
            "Sign in",
          ),
        ),
      )
    }
    if (!s.wallet) return body.replaceChildren(loading("Creating your Solana wallet…"))
    if (s.wallet.address !== address) {
      address = s.wallet.address
      page = 1
      void load()
    }
  })
}
