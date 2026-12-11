// Profile: the signed-in wallet, the Demo Collection coins it holds (from the index) and the pulls made in this
// browser. The page is server-rendered (src/profile-page.tsx); this module fills its placeholders. With the
// indexer configured the page follows the live feed, and with trading on it adds the wallet's listings, the
// offers it made and received, and its trade history.
import { chain } from "../chain.ts"
import { prizeOf } from "../gacha/prizes.ts"
import { NOT_SET, valueText } from "../gacha/values.ts"
import { display, setText } from "../i18n/browser"
import { inventory, readAfterRun } from "../inventory/api.ts"
import { asset } from "../inventory/metadata.ts"
import type { Asset } from "../inventory/types"
import { addressLink, errorBox, indexTime, tierLabel, txLink } from "../inventory/view.ts"
import { onLive, soon } from "../live/feed.ts"
import { walletMarket } from "../market/api.ts"
import { sol } from "../market/fees.ts"
import type { ActivityView, ListingView, OfferView, WalletMarket } from "../market/types"
import { onSession, signIn, signOut } from "../privy.ts"
import { h, loads, lock, short, timeLeft, when, timeElement } from "../ui.ts"
import { coinName } from "./coin-name.ts"
import { coinDetails } from "./coin-sheet.ts"
import { thumb } from "./machine.ts"
import { openAccept, openCancel, openDelist, openList, type TradeView } from "./trade.ts"

const TRADE: Record<ActivityView["kind"], (role: ActivityView["role"]) => string> = {
  Sold: (role) => (role === "buyer" ? "Bought" : "Sold"),
  Listed: () => "Listed",
  ListingUpdated: () => "Price changed",
  Delisted: () => "Delisted",
  OfferMade: () => "Offer made",
  OfferCancelled: () => "Offer cancelled",
}

type Pull = { serial: number; requestSig?: string; settleSig?: string; at?: number }

const cardDate = () =>
  new Intl.DateTimeFormat(display().locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })

async function solBalance(address: string) {
  try {
    const response = await fetch(chain.rpc, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getBalance",
        params: [address, { commitment: "confirmed" }],
      }),
    })
    const value: unknown = (await response.json())?.result?.value
    return typeof value === "number" ? value : null
  } catch {
    return null
  }
}

// Draws are saved per wallet by the draw on Market (`luster-inventory:<pool>:<wallet>`).
function pullsOf(wallet: string): Pull[] {
  try {
    const key = Object.keys(localStorage).find(
      (k) => k.startsWith("luster-inventory:") && k.endsWith(wallet),
    )
    return (key && JSON.parse(localStorage.getItem(key) ?? "null")?.draws) || []
  } catch {
    return []
  }
}

// Small type on purpose: the largest text of the first view stays the server-rendered heading.
const empty = (title: string, action: Node) =>
  h("div", { className: "empty" }, h("p", {}, title), action)
const toMarket = () => h("a", { className: "btn btn-primary", href: "/" }, "Draw a coin")
const signInButton = () =>
  h(
    "button",
    { type: "button", className: "btn btn-primary", onclick: () => signIn().catch(() => {}) },
    "Sign in",
  )

function coinCard(item: Asset, openCoin: (serial: number) => void) {
  const coin = asset(item.serial),
    prize = prizeOf(item.serial)
  return h(
    "li",
    {},
    h(
      "button",
      {
        type: "button",
        className: "prize",
        ariaLabel: coinName(item.serial),
        dataset: { tier: prize.tier },
        onclick: () => openCoin(item.serial),
      },
      tierLabel(prize.tier, prize.tierName),
      h(
        "span",
        { className: "prize-img" },
        h("img", {
          src: `/inventory/images/${coin.image}`,
          srcset: `/images/coins/${coin.design}-320.webp 320w, /inventory/images/${coin.image} 600w`,
          sizes: "(max-width: 767px) 34vw, 180px",
          alt: "",
          width: 320,
          height: 320,
        }),
      ),
      h("span", { className: "prize-name" }, coinName(item.serial)),
      h("span", { className: "prize-row" }, h("b", {}, valueText(item.serial) ?? NOT_SET)),
    ),
  )
}

export default function profile() {
  const walletBox = document.getElementById("p-wallet"),
    coinsBox = document.getElementById("p-coins"),
    pullsBox = document.getElementById("p-pulls")
  if (!walletBox || !coinsBox || !pullsBox) return
  const { open: openCoin } = coinDetails()
  let address: string | null = null,
    page = 1,
    following = false,
    trading: WalletMarket | null = null
  const start = loads()
  const marketLoad = loads()
  const go = (to: number): void => {
    page = to
    lock(coinsBox)
    void load()
  }

  function showWallet(wallet: { address: string; label: string }, balance: number | null) {
    walletBox!.replaceChildren(
      h(
        "div",
        {},
        h(
          "p",
          { className: "wallet-address" },
          addressLink(wallet.address),
          h(
            "span",
            { className: balance == null ? "sk" : "" },
            balance == null ? " · 0.0000 SOL" : ` · ${(balance / 1e9).toFixed(4)} SOL`,
          ),
        ),
        h("p", { className: "wallet-sub" }, wallet.label + " · Devnet"),
      ),
      h(
        "div",
        { className: "wallet-actions" },
        h(
          "button",
          {
            type: "button",
            className: "btn btn-secondary small",
            onclick: async (event: Event) => {
              const button = event.currentTarget as HTMLElement
              try {
                await navigator.clipboard.writeText(wallet.address)
                setText(button, "Copied")
              } catch {
                setText(button, "Copy failed")
              }
            },
          },
          "Copy",
        ),
        h(
          "button",
          { type: "button", className: "btn btn-secondary small", onclick: () => void signOut() },
          "Sign out",
        ),
      ),
    )
  }

  function showPulls(wallet: string) {
    const pulls = pullsOf(wallet)
    if (mounted && pulls.length) {
      pullsBox!.replaceChildren(
        h(
          "ul",
          { className: "prizes orders" },
          pulls.map((pull) =>
            h(
              "li",
              {},
              coinCell(
                pull.serial,
                pull.at ? cardDate().format(pull.at) : "Drawn",
                pull.at ? when(Math.round(pull.at / 1000)) : undefined,
              ),
              pull.settleSig ? txLink(pull.settleSig, "Tx") : "",
            ),
          ),
        ),
      )
      return
    }
    pullsBox!.replaceChildren(
      pulls.length
        ? h(
            "ul",
            { className: "rows" },
            pulls.map((pull) => {
              const prize = prizeOf(pull.serial)
              return h(
                "li",
                {},
                thumb(pull.serial),
                h(
                  "span",
                  { className: "grow" },
                  h(
                    "button",
                    {
                      type: "button",
                      className: "link-button",
                      onclick: () => openCoin(pull.serial),
                    },
                    coinName(pull.serial),
                  ),
                  h("br"),
                  tierLabel(prize.tier, prize.tierName),
                  h("small", {}, valueText(pull.serial) ?? ""),
                ),
                pull.at ? timeElement(Math.round(pull.at / 1000)) : "",
                pull.settleSig ? txLink(pull.settleSig, "Tx") : "",
              )
            }),
          )
        : empty("No pulls from this browser yet", toMarket()),
    )
  }

  const coinCell = (serial: number, note: string, title = note) =>
    h(
      "button",
      {
        type: "button",
        className: "order-coin",
        ariaLabel: coinName(serial),
        onclick: () => openCoin(serial),
      },
      h("span", { className: "prize-img" }, thumb(serial, 320)),
      h("span", { className: "prize-name" }, coinName(serial)),
      h("small", { title }, note),
    )
  const small = (label: string, onclick: () => void) =>
    h("button", { type: "button", className: "btn btn-secondary small", onclick }, label)
  const price = (lamports: string) => h("b", { className: "row-price" }, `${sol(lamports)} SOL`)
  const group = (title: string, rows: Node[], none: string) =>
    h(
      "section",
      { className: "row-group" },
      h("h2", {}, title),
      rows.length
        ? h("ul", { className: "prizes orders" }, rows)
        : h("p", { className: "muted" }, none),
    )

  // Listings, offers and trade history are in the page but hidden until the index says trading is on.
  let mounted = false
  function mountTrading(wallet: string) {
    if (mounted) return
    mounted = true
    showPulls(wallet)
    for (const label of document.querySelectorAll<HTMLElement>(".profile .tabs label[hidden]"))
      label.hidden = false
    const pulls = document.querySelector(".profile .tabs input[value=pulls] + span")
    if (pulls) setText(pulls, "Activity")
  }
  function showTrading(wallet: string) {
    const data = trading
    const listings = document.getElementById("p-listings"),
      offers = document.getElementById("p-offers"),
      trades = document.getElementById("p-trades")
    if (!data || !listings || !offers || !trades) return
    const view = (serial: number): TradeView | null =>
      data.policy && { serial, policy: data.policy, wallet, onDone: () => void loadMarket() }
    const run = (serial: number, open: (v: TradeView) => void) => () => {
      const v = view(serial)
      if (v) open(v)
    }
    const paused = !!data.policy?.paused
    // An expired order returns nothing by itself: the row says what to do and keeps the one button that does it.
    const listingRow = (l: ListingView) =>
      h(
        "li",
        { className: l.expired ? "stale" : "" },
        coinCell(
          l.serial,
          l.expired ? "Expired · delist to get the coin back" : timeLeft(l.expiry),
        ),
        price(l.price),
        h(
          "span",
          { className: "row-actions" },
          l.expired || paused
            ? ""
            : small(
                "Edit price",
                run(l.serial, (v) => openList(v, l.asset, l)),
              ),
          small(
            "Delist",
            run(l.serial, (v) => openDelist(v, l)),
          ),
        ),
      )
    const offerRow = (o: OfferView, received: boolean) =>
      h(
        "li",
        { className: o.expired ? "stale" : "" },
        coinCell(
          o.serial,
          received
            ? `from ${short(o.buyer)} · ${timeLeft(o.expiry)}`
            : o.expired
              ? "Expired · cancel to get your SOL back"
              : timeLeft(o.expiry),
        ),
        price(o.price),
        h(
          "span",
          { className: "row-actions" },
          received
            ? small(
                "Accept",
                run(o.serial, (v) =>
                  openAccept(v, o, data.listings.find((l) => l.asset === o.asset) ?? null),
                ),
              )
            : small(
                "Cancel",
                run(o.serial, (v) => openCancel(v, o)),
              ),
        ),
      )
    const pausedNote = () =>
      paused
        ? h(
            "p",
            { className: "notice warn" },
            "Trading is paused. You can still delist your coins and cancel your offers.",
          )
        : ""
    listings.replaceChildren(
      data.listings.length ? pausedNote() : "",
      data.listings.length
        ? h("ul", { className: "prizes orders" }, data.listings.map(listingRow))
        : empty("Nothing listed. Open one of your coins to list it.", toMarket()),
    )
    offers.replaceChildren(
      data.made.length ? pausedNote() : "",
      group(
        "Received",
        data.received.map((o) => offerRow(o, true)),
        "No offers on your coins yet.",
      ),
      group(
        "Made",
        data.made.map((o) => offerRow(o, false)),
        "You have no open offers.",
      ),
    )
    trades.replaceChildren(
      data.activity.length
        ? group(
            "Trades",
            data.activity.map((a) =>
              h(
                "li",
                {},
                a.serial
                  ? coinCell(
                      a.serial,
                      TRADE[a.kind](a.role) +
                        (a.time ? " · " + cardDate().format(a.time * 1000) : ""),
                      a.time ? when(a.time) : undefined,
                    )
                  : h("span", { className: "grow" }, TRADE[a.kind](a.role)),
                a.price ? price(a.price) : "",
                txLink(a.signature, "Tx"),
              ),
            ),
            "",
          )
        : "",
      h("h2", { className: "group-title" }, "Pulls"),
    )
    for (const [value, n] of [
      ["listings", data.listings.length],
      ["offers", data.received.length],
    ] as const) {
      const label = document.querySelector(`.profile .tabs input[value=${value}]`)?.parentElement
      label?.querySelector(".tab-count")?.remove()
      if (n) label?.append(h("span", { className: "tab-count" }, String(n)))
    }
  }
  async function loadMarket() {
    const current = marketLoad()
    const wallet = address
    if (!wallet || !coinsBox!.isConnected) return
    try {
      const data = await walletMarket(wallet)
      if (!current() || wallet !== address) return
      trading = data
      if (!data.policy) return
      mountTrading(wallet)
      showTrading(wallet)
    } catch (error) {
      if (!current() || wallet !== address) return
      for (const id of ["p-listings", "p-offers", "p-trades"])
        document.getElementById(id)?.replaceChildren(errorBox(error, loadMarket))
    }
  }
  // With the indexer the page follows the live feed: coins, listings, offers and trades update on their own.
  function follow() {
    if (following) return
    following = true
    const coins = soon(() => void load())
    const market = soon(() => void loadMarket())
    onLive((change) => {
      const all = change.action !== "update"
      if (all || change.kinds.some((k) => ["prize", "draw", "pool"].includes(k))) coins()
      if (
        all ||
        change.kinds.some((k) => ["listing", "offer", "sale", "activity", "market"].includes(k))
      )
        market()
    })
  }

  async function load(): Promise<void> {
    // Bound to the wallet and page it was started for; a sign-out, wallet switch or newer page drops it.
    const current = start()
    const wallet = address
    if (!wallet || !coinsBox!.isConnected) return
    try {
      const data = await inventory({ owner: wallet, page, limit: 20 })
      if (!current() || wallet !== address) return
      // A transfer can remove the current page; show the last page that still exists rather than "No coins yet".
      if (data.total && page > data.pages) return go(data.pages)
      readAfterRun(data.index, load)
      showPulls(wallet)
      if (data.index.live) {
        follow()
        if (data.index.live.trading && !trading) void loadMarket()
      }
      coinsBox!.replaceChildren(
        h("p", { className: "fine" }, indexTime(data.index)),
        !data.index.indexedAt
          ? ""
          : data.items.length
            ? h(
                "ul",
                { className: "prizes" },
                data.items.map((item) => coinCard(item, openCoin)),
              )
            : empty("No coins in this snapshot", toMarket()),
        data.pages > 1
          ? h(
              "nav",
              { className: "pager", ariaLabel: "Coin pages" },
              h(
                "button",
                {
                  type: "button",
                  className: "btn btn-secondary small",
                  disabled: page <= 1,
                  onclick: () => go(page - 1),
                },
                "Previous",
              ),
              h("span", {}, `${page} of ${data.pages}`),
              h(
                "button",
                {
                  type: "button",
                  className: "btn btn-secondary small",
                  disabled: page >= data.pages,
                  onclick: () => go(page + 1),
                },
                "Next",
              ),
            )
          : "",
      )
    } catch (error) {
      if (current() && wallet === address) coinsBox!.replaceChildren(errorBox(error, load))
    }
  }

  onSession((s) => {
    if (!s.ready) return
    if (!s.authenticated || !s.wallet) {
      address = null
      trading = null
      start()
      marketLoad()
      const wait = s.authenticated
      walletBox.replaceChildren(
        h(
          "div",
          {},
          h("p", { className: "wallet-address" }, wait ? "Creating your wallet…" : "Not signed in"),
          h(
            "p",
            { className: "wallet-sub" },
            wait ? "One moment." : "Sign in with email or a Solana wallet.",
          ),
        ),
        wait ? "" : signInButton(),
      )
      if (!wait) {
        coinsBox.replaceChildren(empty("Sign in to see your coins", signInButton()))
        pullsBox.replaceChildren(empty("Sign in to see your pulls", signInButton()))
        document.getElementById("p-trades")?.replaceChildren()
        for (const [id, what] of [
          ["p-listings", "listings"],
          ["p-offers", "offers"],
        ])
          document
            .getElementById(id)
            ?.replaceChildren(empty(`Sign in to see your ${what}`, signInButton()))
      }
      return
    }
    if (s.wallet.address === address) return
    const wallet = s.wallet
    address = wallet.address
    page = 1
    trading = null
    for (const id of ["p-coins", "p-listings", "p-offers", "p-trades"])
      document.getElementById(id)?.replaceChildren()
    for (const count of document.querySelectorAll(".profile .tab-count")) count.remove()
    showWallet(wallet, null)
    showPulls(wallet.address)
    void load()
    void solBalance(wallet.address).then((balance) => {
      if (address === wallet.address && balance != null) showWallet(wallet, balance)
      else if (address === wallet.address)
        walletBox.querySelector(".sk")?.replaceWith(document.createTextNode(""))
    })
  })
}
