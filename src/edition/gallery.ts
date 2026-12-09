import { session } from "../privy.ts"
import { h, loads, lock } from "../ui.ts"
import { inventory, syncIfStale } from "../v3/api.ts"
import { coinCard, countsRow, errorBox, freshnessBar, loading } from "../v3/view.ts"

const FILTERS = [
  ["all", "All 100"],
  ["escrow", "In escrow"],
  ["claimed", "Drawn"],
]
const LIMIT = 20

export default function gallery(main: HTMLElement) {
  const params = new URLSearchParams(location.search)
  let page = Math.max(1, Number(params.get("page")) || 1)
  let filter = FILTERS.some(([k]) => k === params.get("status")) ? params.get("status")! : "all"
  const head = h(
    "section",
    { className: "intro" },
    h(
      "div",
      {},
      h("p", { className: "eyebrow" }, "EDITION V3 · SOLANA DEVNET"),
      h("h1", {}, "The gallery"),
      h(
        "p",
        { className: "lede" },
        "100 fictional coins, pre-minted as Metaplex Core assets. Each tile shows the asset’s on-chain owner and whether it is still in escrow, read from a live index of the collection.",
      ),
    ),
    h("a", { className: "btn-primary", href: "/draw" }, "Draw a coin"),
  )
  const status = h("div"),
    stats = h("div"),
    chips = h("div", { className: "chips", role: "group", ariaLabel: "Filter coins" })
  const grid = h("div", { className: "coin-grid", ariaLive: "polite" }),
    pager = h("nav", { className: "pager", ariaLabel: "Gallery pages" })
  main.replaceChildren(head, status, stats, chips, grid, pager)

  const start = loads()
  let poll: ReturnType<typeof setTimeout> | undefined
  const go = (to: number, nextFilter = filter): void => {
    page = to
    filter = nextFilter
    lock(pager)
    void load()
  }
  async function load(): Promise<void> {
    // Only the newest load renders: a slow "All" response must not overwrite a later "In escrow" selection.
    const current = start()
    clearTimeout(poll)
    const url = new URL(location.href)
    url.searchParams.set("page", String(page))
    url.searchParams.set("status", filter)
    history.replaceState(null, "", url)
    chips.replaceChildren(
      ...FILTERS.map(([key, label]) =>
        h(
          "button",
          {
            type: "button",
            className: "chip" + (key === filter ? " selected" : ""),
            ariaPressed: String(key === filter),
            onclick: () => go(1, key),
          },
          label,
        ),
      ),
    )
    grid.setAttribute("aria-busy", "true")
    if (!grid.children.length) grid.replaceChildren(loading("Reading the index…"))
    try {
      const data = await inventory({ page, limit: LIMIT, status: filter })
      if (!current()) return
      if (data.total && page > data.pages) return go(data.pages)
      syncIfStale(data.index, load)
      status.replaceChildren(freshnessBar(data.index, load))
      stats.replaceChildren(countsRow(data.counts, data.index.pool))
      const me = session().wallet?.address
      grid.replaceChildren(
        ...(data.items.length
          ? data.items.map((item) => coinCard(item, me))
          : [
              h(
                "div",
                { className: "empty" },
                h(
                  "h2",
                  {},
                  data.counts.indexed
                    ? "No coins match this filter"
                    : "The index has not seen the collection yet",
                ),
                h(
                  "p",
                  {},
                  data.counts.indexed
                    ? "Try another filter."
                    : data.index.lastError
                      ? "The index cannot read Solana Devnet right now (see the status above). This page retries on its own."
                      : "The first index run starts within a minute. This page refreshes on its own.",
                ),
              ),
            ]),
      )
      pager.replaceChildren(
        h(
          "button",
          {
            type: "button",
            className: "btn-secondary small",
            disabled: page <= 1,
            onclick: () => {
              go(page - 1)
              scrollTo({ top: 0 })
            },
          },
          "← Previous",
        ),
        h(
          "span",
          { className: "label-md" },
          `PAGE ${data.page} OF ${data.pages} · ${data.total} COINS`,
        ),
        h(
          "button",
          {
            type: "button",
            className: "btn-secondary small",
            disabled: page >= data.pages,
            onclick: () => {
              go(page + 1)
              scrollTo({ top: 0 })
            },
          },
          "Next →",
        ),
      )
      if (!data.counts.indexed || data.index.refreshing) poll = setTimeout(load, 20000)
    } catch (error) {
      if (current()) grid.replaceChildren(errorBox(error, load))
    } finally {
      if (current()) grid.removeAttribute("aria-busy")
    }
  }
  void load()
}
