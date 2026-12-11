import { emit } from "../analytics/browser"
// The coin detail. Hierarchy, top to bottom: the coin itself (large image), what it is (tier, name), what it is
// worth and who holds it, the actions, the price chart, then everything else behind tabs. It opens as a sheet on
// Market and Profile; `/?coin=NN` (where the published `/coins/NN` redirects) opens it directly.
//
// What is known without a request (name, tier, traits) renders at once. What the index must answer (holder,
// proof, activity) and the market (listing, offers, sales) arrive into placeholders of the final size. With the
// indexer configured the sheet follows the live feed: a sale, a listing or an offer shows without a reload.
import { designOf, prizeOf } from "../gacha/prizes.ts"
import { onPublishedValues, publishedValue } from "../gacha/values.ts"
import { displayYen as yen, display, setText } from "../i18n/browser"
import { assetBySerial, liveBackend } from "../inventory/api.ts"
import { asset, SIZE } from "../inventory/metadata.ts"
import type { Detail } from "../inventory/types"
import { addressLink, errorBox, holder, indexTime, tierLabel, txLink } from "../inventory/view.ts"
import { onLive, soon } from "../live/feed.ts"
import { coinMarket } from "../market/api.ts"
import { sol, solShort } from "../market/fees.ts"
import { demoPriceHistory, salesHistory } from "../market/prices.ts"
import type { CoinMarket, OfferView } from "../market/types"
import { onSession, session, signIn } from "../privy.ts"
import { h, loads, pad2, short, timeLeft as until, timeElement } from "../ui.ts"
import { coinName } from "./coin-name.ts"
import { chartSkeleton, priceChart } from "./price-chart.ts"
import { openSheet } from "./sheet.ts"
import {
  openAccept,
  openBuy,
  openCancel,
  openDelist,
  openList,
  openOffer,
  type TradeView,
} from "./trade.ts"

const KIND: Record<string, string> = {
  create: "Minted",
  transfer: "Transferred",
  burn: "Burned",
  sale: "Sold",
}
type Tab = "Details" | "Offers" | "Proof" | "Activity"
const sk = (text: string) => h("span", { className: "sk" }, text)
export function coinDetails(onDraw?: () => void, isListed?: (serial: number) => boolean) {
  let shown: { serial: number; close: () => void } | null = null
  const linkedCoin = () => {
    const serial = Number(new URLSearchParams(location.search).get("coin"))
    return Number.isInteger(serial) && serial >= 1 && serial <= SIZE ? serial : null
  }
  function open(serial: number, reason: "open" | "resume_after_login" = "open") {
    if (linkedCoin() !== serial) {
      const url = new URL(location.href)
      url.searchParams.set("coin", pad2(serial))
      history.pushState({ ...history.state, lusterCoin: serial }, "", url)
    }
    show(serial, reason)
  }
  function show(serial: number, reason: "open" | "resume_after_login" = "open") {
    shown?.close()
    const close = openCoin(serial, {
      onDraw,
      isListed,
      reason,
      onClose: () => {
        if (shown !== detail) return
        shown = null
        if (linkedCoin() !== serial) return
        if (history.state?.lusterCoin === serial) history.back()
        else {
          const url = new URL(location.href)
          url.searchParams.delete("coin")
          history.replaceState(history.state, "", url)
        }
      },
      resume: () => open(serial, "resume_after_login"),
    })
    const detail = { serial, close }
    shown = detail
  }
  window.addEventListener("popstate", () => {
    const serial = linkedCoin()
    if (serial === shown?.serial) return
    const previous = shown
    shown = null
    previous?.close()
    if (serial !== null) show(serial)
  })
  const linked = linkedCoin()
  if (linked !== null) show(linked)
  return { open, linked }
}

function openCoin(
  serial: number,
  {
    onDraw,
    isListed,
    reason,
    onClose,
    resume,
  }: {
    onDraw?: () => void
    isListed?: (serial: number) => boolean
    reason: "open" | "resume_after_login"
    onClose: () => void
    resume: () => void
  },
) {
  const design = designOf(serial)
  const name = coinName(serial)
  const start = loads()
  let tab: Tab = "Details"
  let refresh = () => {}
  let repaint = () => {}
  let repaintPrice = () => {}
  const info = h("div", { className: "coin-info" })
  function renderCoin(n: number) {
    const current = start()
    const coin = asset(n),
      prize = prizeOf(n)
    const generation = loads()
    const status = h("p", { className: "chip-status" }, sk("Checking holder"))
    const price = h(
      "p",
      { className: "coin-price" },
      // The demo value is known at once; with the indexer the price waits for the coin's market.
      ...(liveBackend() === null
        ? [h("b", {}, yen(prize.valueJpy)), h("span", {}, "gacha value, demo")]
        : [h("b", { className: "sk" }, "0.00 SOL")]),
    )
    const updated = h("p", { className: "coin-updated fine" })
    const actions = h(
      "div",
      { className: "coin-actions" },
      h("span", { className: "sk sk-button" }),
    )
    const chart = h("div", { className: "chart-slot" }, chartSkeleton())
    const panel = h("div", { className: "coin-panel", role: "tabpanel" })
    const tabsRow = h("div", { className: "tabs-row", role: "tablist" })
    let detail: Detail | null = null,
      // null is the D1 backend. An unavailable live quote must never show demo prices.
      market: CoinMarket | null | undefined,
      detailError: unknown = null,
      charted = ""
    const tile = (label: string, value: Node | string) =>
      h("div", { className: "tile" }, h("dt", {}, label), h("dd", {}, value))
    const me = () => session().wallet?.address ?? null
    const policy = () => (market?.policy && !market.policy.paused ? market.policy : null)
    const mine = () => {
      const wallet = me()
      const a = detail?.asset
      return !!wallet && (a?.owner === wallet || market?.listing?.seller === wallet)
    }
    // A trade needs a wallet. The sheet is modal, and a sign-in prompt cannot show above a modal: a signed-out
    // visitor signs in with the sheet closed and returns to the same coin.
    const view = (): TradeView | null => {
      const wallet = me()
      const p = market?.policy
      if (wallet && p) return { serial: n, policy: p, wallet, onDone: () => refresh() }
      if (!wallet) {
        sheet.close()
        let off: (() => void) | undefined
        const stop = () => off?.()
        off = onSession((s) => {
          if (!s.wallet) return
          queueMicrotask(stop)
          resume()
        })
        setTimeout(stop, 120_000)
        void signIn().catch(stop)
      }
      return null
    }

    function tabs(): Tab[] {
      return (
        market === undefined ? (detail?.index.live ?? liveBackend())?.trading : market?.policy
      )
        ? ["Details", "Offers", "Proof", "Activity"]
        : ["Details", "Proof", "Activity"]
    }
    function offerRow(offer: OfferView) {
      const own = offer.buyer === me()
      return h(
        "li",
        {},
        h(
          "span",
          { className: "grow" },
          h("b", {}, `${sol(offer.price)} SOL`),
          own ? " · yours" : ` · ${short(offer.buyer)}`,
        ),
        h("time", {}, until(offer.expiry)),
        own
          ? h(
              "button",
              {
                type: "button",
                className: "btn btn-secondary small",
                onclick: () => {
                  const v = view()
                  if (v) openCancel(v, offer)
                },
              },
              "Cancel",
            )
          : mine() && policy()
            ? h(
                "button",
                {
                  type: "button",
                  className: "btn btn-secondary small",
                  onclick: () => {
                    const v = view()
                    if (v) openAccept(v, offer, market?.listing ?? null)
                  },
                },
                "Accept",
              )
            : "",
      )
    }

    function show(next: Tab) {
      tab =
        tabs().includes(next) && !(next === "Offers" && (!market || detailError)) ? next : "Details"
      if (detailError)
        actions.replaceChildren(...(tab === "Details" ? [errorBox(detailError, load)] : []))
      const focused = tabsRow.contains(document.activeElement)
        ? (document.activeElement as HTMLElement).dataset.tab
        : undefined
      tabsRow.replaceChildren(
        ...tabs().map((name) =>
          h(
            "button",
            {
              type: "button",
              role: "tab",
              dataset: { tab: name },
              className: "tab",
              ariaSelected: String(name === tab),
              disabled: name === "Offers" && (!market || !!detailError),
              onclick: () => show(name),
            },
            name,
            name === "Offers" && market?.offers.length
              ? h("span", { className: "tab-count" }, String(market.offers.length))
              : "",
          ),
        ),
      )
      if (focused)
        tabsRow
          .querySelector<HTMLElement>(`[data-tab="${focused}"]`)
          ?.focus({ preventScroll: true })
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
      if (tab === "Offers")
        return panel.replaceChildren(
          market?.offers.length
            ? h("ul", { className: "rows compact offers" }, market.offers.map(offerRow))
            : h("p", { className: "muted" }, "No offers yet."),
        )
      if (detailError) return panel.replaceChildren(errorBox(detailError, load))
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
                  ? "Ownership unavailable"
                  : a.owner
                    ? addressLink(a.owner)
                    : holder(a).text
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
                          (e.price ? ` for ${sol(e.price)} SOL` : "") +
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
                detail.asset.indexed === false
                  ? "Transfer history unavailable."
                  : "No transfers indexed yet.",
              ),
      )
    }

    repaintPrice = () => {
      if (!detail || detailError) return
      const listing = market?.listing
      const open = listing && !listing.expired ? listing : null
      const last = market?.sales[0]
      price.replaceChildren(
        ...(open
          ? [
              h("b", {}, `${solShort(open.price)} SOL`),
              h("span", {}, `listed · ${until(open.expiry)}`),
            ]
          : last
            ? [h("b", {}, `${solShort(last.price)} SOL`), h("span", {}, "last sale")]
            : market
              ? [
                  h(
                    "b",
                    {},
                    publishedValue(n) ??
                      (market.declared ? `${solShort(market.declared)} SOL` : "Not set"),
                  ),
                  h("span", {}, "gacha value"),
                ]
              : market === null
                ? [h("b", {}, yen(prize.valueJpy)), h("span", {}, "gacha value, demo")]
                : [h("b", { ariaLabel: "Price unavailable" }, "—")]),
      )
    }
    // Who holds the coin, what it costs and what the visitor can do with it. Called on every answer and on
    // every change of the live feed, so it replaces content in place and never resets the tab or the chart.
    function paint() {
      if (!detail || detailError) return
      if (!detail.index.indexedAt || detail.asset.indexed === false) {
        status.className = "chip-status warn"
        setText(status, "Ownership unavailable")
        actions.replaceChildren()
        repaintPrice()
        return
      }
      const wallet = me()
      const listing = market?.listing ?? null
      const own = !!listing && listing.seller === wallet
      // A listing past its expiry cannot be bought; its coin waits in escrow for the seller to delist it.
      const open = listing && !listing.expired ? listing : null
      const state = listing?.expired
        ? { tone: "warn", text: own ? "Your listing expired" : "Listing expired" }
        : listing
          ? {
              tone: own ? "mine" : "ok",
              text: own ? "Your listing" : `Listed by ${short(listing.seller)}`,
            }
          : holder(detail.asset, wallet)
      status.className = "chip-status " + state.tone
      setText(status, state.text)
      repaintPrice()
      const button = (label: string, onclick: (() => void) | null, primary = false) =>
        h(
          "button",
          {
            type: "button",
            className: "btn " + (primary ? "btn-primary" : "btn-secondary"),
            disabled: !onclick,
            onclick,
          },
          label,
        )
      const act = (open: (v: TradeView) => void) => () => {
        const v = view()
        if (v) open(v)
      }
      if (detail.asset.inEscrow)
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
      else if (market === undefined && detail.index.live?.trading) {
        const owner = wallet && detail.asset.owner === wallet
        const forSale = isListed?.(n)
        actions.replaceChildren(
          ...(forSale
            ? [button("Buy now", null, true), button("Make offer", null)]
            : [button(owner ? "List for sale" : "Make offer", null, true)]),
        )
      }
      // The seller can always take their coin back: while trading is paused and after the listing expired,
      // delisting is the one thing left to do.
      else if (listing && own && market?.policy && (listing.expired || market.policy.paused))
        actions.replaceChildren(
          button(
            "Delist",
            act((v) => openDelist(v, listing)),
            true,
          ),
          h("small", {}, listing.expired ? "Delist to get the coin back" : "Trading is paused"),
        )
      // Trading is off on this deployment, or paused on chain: the slot shows what will be possible.
      else if (!policy())
        actions.replaceChildren(
          ...(wallet && detail.asset.owner === wallet
            ? [button("List for sale", null, true)]
            : [button("Buy now", null, true), button("Make offer", null)]),
          h("small", {}, market?.policy?.paused ? "Trading is paused" : "Trading opens soon"),
        )
      else if (listing && own)
        actions.replaceChildren(
          button(
            "Edit price",
            act((v) => openList(v, listing.asset, listing)),
            true,
          ),
          button(
            "Delist",
            act((v) => openDelist(v, listing)),
          ),
        )
      else if (open)
        actions.replaceChildren(
          button(
            `Buy now · ${solShort(open.price)} SOL`,
            act((v) => openBuy(v, open)),
            true,
          ),
          button(
            "Make offer",
            act((v) => openOffer(v, open.asset, open)),
          ),
        )
      else if (listing)
        actions.replaceChildren(
          button("Buy now", null, true),
          h("small", {}, "This listing expired"),
        )
      else if (wallet && detail.asset.owner === wallet)
        actions.replaceChildren(
          button(
            "List for sale",
            act((v) => openList(v, detail!.asset.id)),
            true,
          ),
          market?.offers.length
            ? button(`${market.offers.length} offer${market.offers.length === 1 ? "" : "s"}`, () =>
                show("Offers"),
              )
            : "",
        )
      else
        actions.replaceChildren(
          button(
            "Make offer",
            detail.asset.minted ? act((v) => openOffer(v, detail!.asset.id)) : null,
            true,
          ),
        )
    }
    // The chart is redrawn only when its series changes, so a crosshair or a chosen range survives other updates.
    function paintChart() {
      if (market === undefined) {
        if (charted === "unavailable") return
        charted = "unavailable"
        chart.replaceChildren(
          h(
            "div",
            { className: "chart chart-unavailable" },
            h("p", { role: "status" }, "Price history unavailable"),
            h(
              "button",
              { type: "button", className: "btn btn-secondary small", onclick: load },
              "Try again",
            ),
          ),
        )
        return
      }
      const key = market
        ? "sales:" + market.sales.map((s) => s.id).join() + market.declared
        : "demo"
      if (key === charted) return
      charted = key
      chart.replaceChildren(priceChart(market ? salesHistory(n, market) : demoPriceHistory(n)))
    }

    info.replaceChildren(
      h("div", { className: "coin-top" }, tierLabel(prize.tier, prize.tierName), status),
      updated,
      h("h2", {}, name),
      h(
        "p",
        { className: "coin-kind" },
        coin.metal,
        " ",
        display().locale === "en" ? coin.denomination.toLowerCase() : coin.denomination,
      ),
      price,
      actions,
      chart,
      tabsRow,
      panel,
    )
    show(tab)
    // The D1 index has no sales: its chart is the labelled demo series and needs no request.
    if (liveBackend() === null) {
      market = null
      paintChart()
    }

    async function load() {
      if (!current()) return
      const latest = generation()
      let data: Detail
      try {
        data = await assetBySerial(n)
      } catch (error) {
        if (!current() || !latest()) return
        detailError = error
        status.className = "chip-status warn"
        setText(status, "Coin data unavailable")
        if (!detail) {
          price.replaceChildren(h("b", {}, "—"))
          chart.replaceChildren()
          charted = ""
        }
        show(tab)
        return
      }
      if (!current() || !latest()) return
      const quote = data.index.live ? await coinMarket(n).catch(() => undefined) : null
      if (!current() || !latest()) return
      const retryFocused = chart.contains(document.activeElement) && charted === "unavailable"
      detail = data
      updated.replaceChildren(indexTime(data.index))
      detailError = null
      market = quote
      paintChart()
      paint()
      show(tab)
      if (retryFocused && market)
        chart
          .querySelector<HTMLButtonElement>('[aria-pressed="true"]')
          ?.focus({ preventScroll: true })
    }
    refresh = load
    repaint = () => {
      paint()
      show(tab)
    }
    void load()
  }

  const again = soon(() => refresh())
  const off = onLive((change) => {
    if (
      change.action !== "update" ||
      change.kinds.some((k) => ["listing", "offer", "sale", "prize", "draw", "market"].includes(k))
    )
      again()
  })
  // Signing in or switching wallets changes what the visitor may do with the coin.
  const offSession = onSession(() => repaint())
  const offValues = onPublishedValues(() => repaintPrice())
  const sheet = openSheet(
    name,
    h(
      "div",
      { className: "coin-view", dataset: { tier: prizeOf(serial).tier } },
      h(
        "div",
        { className: "coin-photo" },
        h("img", {
          src: `/inventory/images/${design.image}`,
          srcset: `/images/coins/${design.id}-320.webp 320w, /inventory/images/${design.image} 600w`,
          sizes: "(max-width: 767px) 240px, 360px",
          alt: `${name}, illustrative photo of a fictional coin`,
          width: 600,
          height: 600,
        }),
      ),
      info,
    ),
    () => {
      off()
      offSession()
      offValues()
      refresh = () => {}
      start() // drops any answer still on its way
      onClose()
    },
  )
  if (reason === "open") emit("coin_detail_open", {})
  sheet.dialog.classList.add("wide")
  renderCoin(serial)
  return () => sheet.close()
}
