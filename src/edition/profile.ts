// Profile: the signed-in wallet, the Edition V3 coins it holds (from the index), and the pulls and the unopened pack
// saved in this browser. The page is server-rendered (src/profile-page.tsx); this module fills its placeholders.
import { copyButton } from "../copy-button.ts"
import { drawPrice } from "../gacha/draw-price"
import { prizeOf } from "../gacha/prizes.ts"
import type { OpenPurchase, PurchaseRecord, SavedPurchase } from "../gacha/purchase-record"
import { sol } from "../gacha/purchase-view"
import { display, displayYen as yen, relabelLinks, setText } from "../i18n/browser"
import { message } from "../i18n/messages"
import { asset, coinDisplayName, imagePath, PACK_NAME } from "../inventory/v3.ts"
import { showWalletConnectionFailure } from "../operation-notice"
import { onSession, reconnectWallet, session, signIn } from "../privy.ts"
import { h, loads, lock, timeElement } from "../ui.ts"
import { indexPoll, invalidateOwnedInventory, inventory } from "../v3/api.ts"
import type { Asset, Inventory } from "../v3/types"
import { addressLink, errorBox, tierLabel, txLink } from "../v3/view.ts"
import { isEmbeddedClient, type WalletAccess } from "../wallet-access"
import { walletScope } from "../wallet-scope"
import { openCoin } from "./coin-sheet.ts"
import { invalidateBalance, openDeposit, readBalance, walletBalance } from "./deposit"
import { balanceForDraw } from "./draw-balance"
import { mountDrawCost } from "./draw-cost"
import { openResultSheet, pullRow, thumb } from "./machine.ts"
import paginationLabel from "./profile-pagination-label.json"
import { purchaseResultCard } from "./purchase-result"
import { savedPurchases, savedPurchasesReady } from "./purchase-source"
import type { Sheet } from "./sheet.ts"
import { solBalance } from "./wallet-balance-display"

// Small type on purpose: the largest text of the first view stays the server-rendered heading.
const empty = (title: string, action?: Node) =>
  h("div", { className: "empty" }, h("p", {}, title), action ?? "")
// Secondary: the wallet card above already holds the page's one primary action.
const toMarket = () => h("a", { className: "btn btn-secondary", href: "/" }, "Draw a coin")
const signInButton = () =>
  h(
    "button",
    { type: "button", className: "btn btn-primary", onclick: () => signIn().catch(() => {}) },
    "Sign in",
  )

function canReconnect(wallet: WalletAccess) {
  return (
    wallet.kind === "unselected" ||
    (wallet.kind === "disconnected" && !isEmbeddedClient(wallet.account.client))
  )
}

const cardContent = (label: Node, image: Node, name: string, detail: Node) => [
  label,
  h("span", { className: "prize-img" }, image),
  h("span", { className: "prize-name" }, name),
  h("span", { className: "prize-row" }, h("span", { className: "prize-left" }), detail),
]

function coinCard(item: Asset, open: (serial: number, opener: HTMLButtonElement) => void) {
  const coin = asset(item.serial),
    prize = prizeOf(item.serial)
  return h(
    "li",
    { dataset: { serial: String(item.serial) } },
    h(
      "button",
      {
        type: "button",
        className: "prize",
        dataset: { tier: prize.tier },
        onclick(this: HTMLButtonElement) {
          open(item.serial, this)
        },
      },
      cardContent(
        tierLabel(prize.tier, prize.tierName),
        h("img", {
          src: imagePath(coin.image),
          srcset: `/images/coins/${coin.design}-320.webp 320w, ${imagePath(coin.image)} 600w`,
          sizes: "(max-width: 767px) 34vw, 180px",
          alt: "",
          width: 320,
          height: 320,
        }),
        coinDisplayName(coin),
        h("b", { dataset: { jpy: String(prize.valueJpy) } }, yen(prize.valueJpy)),
      ),
    ),
  )
}

// The links to an unopened pack carry no `data-free-draw`: Gacha opens the saved purchase by itself, and a press must
// not start a new one when another tab has already opened the pack.
const packCard = () =>
  h(
    "li",
    {},
    h(
      "a",
      { className: "prize prize-pack", href: "/" },
      cardContent(
        h("span", { className: "tier-label" }, "Unopened"),
        h("img", { src: "/gacha/pack.webp", alt: "", width: 240, height: 320 }),
        PACK_NAME,
        h("span", { className: "link-button" }, "Open"),
      ),
    ),
  )

const packRow = (summary: Node, meta: (Node | string)[]) =>
  pullRow({
    title: PACK_NAME,
    image: h("img", {
      className: "thumb",
      src: "/gacha/pack.webp",
      alt: "",
      width: 40,
      height: 40,
    }),
    summary: [summary],
    meta,
  })

export default function profile(signal: AbortSignal) {
  const walletBox = document.getElementById("p-wallet"),
    coinsBox = document.getElementById("p-coins"),
    pullsBox = document.getElementById("p-pulls"),
    drawCostRow = document.getElementById("profile-draw-cost")
  if (!walletBox || !coinsBox || !pullsBox || !drawCostRow) return
  // The server's coin cards with their words still to come, shown while a wallet's coins load.
  const placeholders = [...coinsBox.querySelectorAll(".session-other .prizes > li")]
  const walletPlaceholder = walletBox
    .querySelector(".session-other")!
    .cloneNode(true) as HTMLElement
  const pullsPlaceholder = pullsBox.querySelector(".session-other")!
  // The row stays where the server put it for the first wallet, and moves into every card built after that.
  let drawCost = drawCostRow,
    historySheet: Sheet | null = null,
    page = 1
  /** What Coins shows. `page` above can already be the next one, still on its way. */
  let coins: { page: number; list: Inventory | "loading" | "unreadable" } = {
    page: 1,
    list: "loading",
  }
  /** The purchase this wallet has not opened, and the list of coins that starts with it. */
  let unopened:
    | { open: OpenPurchase; list: HTMLUListElement; serial?: number; emptyLastAt?: number | null }
    | undefined
  const coinsTab = document.querySelector<HTMLInputElement>("input[value=coins]")
  let pageFocus = false
  let lastPage: { key: string; answer: Promise<Inventory> } | undefined
  let ticketRead: AbortController | undefined
  let scope: ReturnType<typeof walletScope> = null
  let polling: AbortController | undefined
  let schedule: ReturnType<typeof indexPoll> | undefined
  let needed: number | undefined
  let reconnectButton: HTMLButtonElement | undefined
  let reconnectStatus: HTMLParagraphElement | undefined
  let connectionNotice: (() => void) | undefined
  let walletCard:
    | { balance: HTMLSpanElement; add: HTMLButtonElement; draw: HTMLAnchorElement }
    | undefined
  const paintBalance = () => {
    if (!walletCard) return
    const { balance, add, draw } = walletCard
    const value = walletBalance()
    const failed = value === null
    const loading = value === undefined
    const addFirst = value != null && needed !== undefined && value < needed
    const drawFirst = !addFirst && (failed || (!loading && needed !== undefined))
    balance.classList.toggle("sk", loading)
    setText(balance, solBalance(value ?? null))
    add.classList.toggle("btn-primary", addFirst)
    add.classList.toggle("btn-secondary", !addFirst)
    draw.classList.toggle("btn-primary", drawFirst)
    draw.classList.toggle("btn-secondary", !drawFirst)
  }
  document.addEventListener("luster-balance", paintBalance, { signal })
  const start = loads()
  const go = (to: number, readsLeft?: number): void => {
    if (readsLeft !== undefined) invalidateOwnedInventory()
    if (coinsBox.querySelector(".pager button:focus")) {
      pageFocus = true
      coinsTab?.focus({ preventScroll: true })
    }
    page = to
    if (unopened) showCoins(page)
    else lock(coinsBox)
    void load(readsLeft)
  }

  async function reconnect() {
    const before = session()
    const previousScope = walletScope()
    if (signal.aborted || reconnectButton?.disabled || !canReconnect(before.wallet)) return
    connectionNotice?.()
    const result = await reconnectWallet(signal)
    const after = session()
    const current = walletScope()
    if (
      signal.aborted ||
      before.user?.id !== after.user?.id ||
      (previousScope && previousScope !== current)
    )
      return
    if (result === "connected") {
      if (previousScope && current) {
        invalidateBalance(current.address)
        paintBalance()
        void readBalance(current.address, false, { signal }).catch(() => {})
      }
      walletCard?.add.focus({ preventScroll: true })
      return
    }
    if (!canReconnect(after.wallet)) return
    reconnectButton?.focus({ preventScroll: true })
    if (result === "cancelled" && reconnectStatus) setText(reconnectStatus, "Wallet not connected")
    else connectionNotice = showWalletConnectionFailure(result, { retry: () => void reconnect() })
  }

  function reconnectControls() {
    if (!reconnectButton) {
      reconnectButton = h("button", {
        type: "button",
        className: "btn btn-primary",
        dataset: { profileReconnect: "" },
        onclick: () => void reconnect(),
      })
      reconnectStatus = h("p", { className: "sr-only", role: "status" })
    }
    return { button: reconnectButton, status: reconnectStatus! }
  }

  function updateReconnectButton(button: HTMLButtonElement, connecting: boolean) {
    button.disabled = connecting
    setText(button, connecting ? "Reconnecting…" : "Reconnect wallet")
    if (connecting) button.prepend(h("span", { className: "spinner", ariaHidden: "true" }))
    reconnectStatus?.replaceChildren()
  }

  function showReconnect(connecting: boolean) {
    const description = "Reconnect to see your balance and coins."
    const { button, status } = reconnectControls()
    if (!button.isConnected) {
      walletBox!.replaceChildren(
        h(
          "div",
          {},
          h("p", { className: "wallet-address" }, "Wallet not connected"),
          h("p", { className: "wallet-sub" }, description),
          status,
        ),
        button,
      )
      coinsBox!.replaceChildren(empty(description))
      pullsBox!.replaceChildren(empty(description))
    }
    updateReconnectButton(button, connecting)
  }

  function showAccountReconnect(wallet: WalletAccess) {
    const connecting = wallet.kind === "connecting" && !!wallet.account
    if (!connecting && !canReconnect(wallet)) {
      reconnectButton?.remove()
      reconnectStatus?.remove()
      return
    }
    const { button, status } = reconnectControls()
    button.classList.replace("btn-primary", "btn-secondary")
    if (!button.isConnected) walletCard?.draw.closest(".wallet-purchase")?.append(button, status)
    updateReconnectButton(button, connecting)
  }

  /** The server's card, for the first wallet and only as a whole. Another wallet gets a new card, so a press that
   * began on the card of one wallet never ends on that of another. */
  function servedCard() {
    if (walletCard) return null
    const card = walletBox!.querySelector(".session-other")
    const summary = card?.querySelector(".wallet-summary"),
      add = card?.querySelector<HTMLButtonElement>(".wallet-actions button"),
      draw = card?.querySelector<HTMLAnchorElement>(".wallet-actions a[data-free-draw]")
    return summary && add && draw ? { summary, add, draw } : null
  }

  function showWallet(current: NonNullable<typeof scope>, walletSignal: AbortSignal) {
    // The served controls never leave the document: taking out one that is being pressed, even to put it back,
    // loses the click.
    const served = servedCard()
    const balance = h("span")
    const add =
      served?.add ?? h("button", { type: "button", className: "btn btn-secondary" }, "Add SOL")
    add.removeAttribute("aria-disabled")
    add.onclick = (event) => openDeposit(event)
    const draw =
      served?.draw ??
      h(
        "a",
        {
          className: "btn btn-secondary",
          href: "/",
          dataset: { freeDraw: "" },
          ariaDescribedBy: drawCost.id,
        },
        "Draw now",
      )
    walletCard = { balance, add, draw }
    needed = undefined
    paintBalance()
    // The first-render row may have been detached during sign-in or a language change.
    for (const label of drawCost.querySelectorAll<HTMLElement>("[data-copy]"))
      label.textContent = message(label.dataset.copy!, display().locale)
    const summary = h(
      "div",
      { className: "wallet-summary" },
      h("p", { className: "wallet-label" }, "Balance"),
      h("p", { className: "wallet-balance", ariaLive: "polite" }, balance),
      h(
        "p",
        { className: "wallet-id" },
        addressLink(current.address),
        copyButton({
          value: current.address,
          isCurrent: () => !signal.aborted && walletScope() === current,
        }),
        h("span", { className: "wallet-network" }, "Devnet"),
      ),
    )
    if (served) {
      served.summary.replaceWith(summary)
      // Hidden, but its text and its Sign in button would stay in the card.
      walletBox!.querySelector(".session-out")?.remove()
    } else
      walletBox!.replaceChildren(
        summary,
        h(
          "div",
          { className: "wallet-purchase" },
          drawCost,
          h("div", { className: "wallet-actions" }, add, draw),
        ),
      )
    void mountDrawCost(drawCost, walletSignal).then((cost) => {
      const price = drawPrice()
      if (!cost || price === null || walletSignal.aborted || walletScope() !== current) return
      needed = balanceForDraw(price, cost)
      paintBalance()
    })
  }

  function openPull(pull: SavedPurchase, opener: HTMLButtonElement) {
    const wallet = walletScope()
    if (!wallet || pull.buyer !== wallet.address) return
    // Only the visit that bought the coin could still ask the providers about its block value.
    const card = purchaseResultCard(pull, pull.check ?? { kind: "unchecked" })
    historySheet = openResultSheet(card, { opener })
  }

  function openDetail(serial: number, opener: HTMLButtonElement) {
    historySheet = openCoin(serial, undefined, undefined, signal, opener)
  }

  function showPulls({ open, results, refunds }: PurchaseRecord) {
    // A coin can arrive before its pack is opened. Its row would give the result away.
    const seen = results.filter(({ ticket }) => ticket !== open?.ticket)
    const pulls = [...seen, ...refunds].sort((a, b) => b.at - a.at)
    pullsBox!.replaceChildren(
      open || pulls.length
        ? h(
            "ul",
            { className: "rows" },
            open &&
              packRow(h("small", {}, "Unopened"), [
                h("a", { className: "link-button", href: "/", ariaLabel: "Open the pack" }, "Open"),
              ]),
            pulls.map((pull) => {
              const meta = [
                timeElement(Math.round(pull.at / 1000)),
                ...(pull.signature ? [txLink(pull.signature, "Tx")] : []),
              ]
              if ("paid" in pull)
                return packRow(
                  h(
                    "small",
                    { className: "refund" },
                    `Refunded ${sol(pull.paid).replace(" ", "\u00a0")}`,
                  ),
                  meta,
                )
              const prize = prizeOf(pull.serial)
              return pullRow({
                title: coinDisplayName(asset(pull.serial)),
                image: thumb(pull.serial),
                summary: [
                  tierLabel(prize.tier, prize.tierName),
                  h("small", { dataset: { jpy: String(prize.valueJpy) } }, yen(prize.valueJpy)),
                ],
                open: (opener) => openPull(pull, opener),
                meta,
              })
            }),
          )
        : empty("No pulls from this browser yet", toMarket()),
    )
  }

  function setUnopened({ open, results }: PurchaseRecord) {
    if (open?.ticket !== unopened?.open.ticket)
      unopened = open && { open, list: h("ul", { className: "prizes" }, packCard()) }
    const saved = results.find(
      (result) => result.ticket === open?.ticket && result.buyer === scope?.address,
    )
    if (unopened && saved) unopened.serial = saved.serial
  }

  function withhold(serial: number | undefined) {
    if (typeof serial === "number") coinsBox!.querySelector(`li[data-serial="${serial}"]`)?.remove()
  }

  /** Another tab can open the pack, or buy one, while this page is on screen or kept for Back. */
  function recheckUnopened(restored = false) {
    if (signal.aborted || !scope || scope !== walletScope()) return
    const record = savedPurchases(scope.address)
    const previous = unopened?.open.ticket
    const serial = unopened?.serial
    const changed = record.open?.ticket !== previous
    setUnopened(record)
    const redraw = changed || serial !== unopened?.serial
    if (redraw) {
      if (changed) {
        if (previous) invalidateOwnedInventory()
        showCoins(page)
      } else withhold(unopened?.serial)
      void load()
    }
    if (changed || restored) showPulls(record)
    return redraw
  }
  window.addEventListener("storage", () => recheckUnopened(), { signal })
  window.addEventListener("pageshow", ({ persisted }) => persisted && recheckUnopened(true), {
    signal,
  })

  function pager({ pages }: Inventory, page: number) {
    return h(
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
      h("span", {}, `${page}${paginationLabel.separator}${pages}`),
      h(
        "button",
        {
          type: "button",
          className: "btn btn-secondary small",
          disabled: page >= pages,
          onclick: () => go(page + 1),
        },
        "Next",
      ),
    )
  }

  function showCoins(loadingPage?: number) {
    if (loadingPage !== undefined) coins = { page: loadingPage, list: "loading" }
    const { page, list } = coins
    let cards: Node[] = []
    let below: Node | string = ""
    if (list === "loading") {
      cards = placeholders.map((card) => {
        const copy = card.cloneNode(true) as HTMLElement
        copy.ariaHidden = "true"
        return copy
      })
      below = h("p", { className: "sr-only", role: "status" }, "Loading…")
    } else if (list === "unreadable") below = errorBox(() => void load())
    else {
      for (const item of list.items)
        if (item.serial !== unopened?.serial) cards.push(coinCard(item, openDetail))
      if (list.pages > 1) below = pager(list, page)
    }
    const pack = page === 1 || typeof list === "string" ? unopened?.list : undefined
    if (pack) {
      // The pack takes the place of the first placeholder and stays in the document: a press on it while the coins
      // arrive would lose its click.
      while (pack.children.length > 1) pack.lastElementChild!.remove()
      pack.append(...(list === "loading" ? cards.slice(1) : cards))
      for (const node of [...coinsBox!.childNodes]) if (node !== pack) node.remove()
      if (!pack.isConnected) coinsBox!.append(pack)
      coinsBox!.append(below)
      return
    }
    let content: Node | string = ""
    if (cards.length)
      content = h("ul", { className: "prizes", ariaHidden: list === "loading" || null }, cards)
    else if (list !== "unreadable") content = empty("No coins yet", toMarket())
    const packFocused = document.activeElement?.matches("#p-coins .prize-pack")
    coinsBox!.replaceChildren(content, below)
    if (packFocused) coinsTab?.focus()
  }

  async function load(readsLeft = 4, retried = false): Promise<void> {
    // Bound to the wallet and page it was started for; a sign-out, wallet switch or newer page drops it.
    const current = start()
    const requestScope = scope
    if (!requestScope || signal.aborted || !coinsBox!.isConnected) return
    ticketRead?.abort()
    const active = () => !signal.aborted && current() && requestScope === walletScope()
    let data: Inventory | undefined
    let checkingLast = retried
    try {
      data = await inventory({ owner: requestScope.address, page, limit: 20 })
      readsLeft--
      if (!active() || recheckUnopened()) return
      const pending = page <= data.pages ? unopened : undefined
      if (pending && pending.serial === undefined) {
        ticketRead = new AbortController()
        const lifetime = AbortSignal.any([ticketRead.signal, signal])
        const { unopenedCoin } = await import("./profile-ticket")
        const serial = await unopenedCoin(
          pending.open,
          requestScope.address,
          data.index.indexedSlot,
          lifetime,
        )
        if (!active() || recheckUnopened()) return
        pending.serial = serial ?? undefined
        withhold(pending.serial)
      }
      const slot = data.index.indexedSlot ?? null
      const singleLast = data.total > 20 && data.total % 20 === 1
      if (singleLast && pending?.serial !== undefined && pending.emptyLastAt !== slot) {
        checkingLast = true
        const key = `${requestScope.address}/${pending.open.ticket}/${slot}/${data.total}`
        if (page < data.pages && lastPage?.key !== key) {
          if (!readsLeft) throw new Error("Ownership changed while checking the last page")
          readsLeft--
          lastPage = { key, answer: inventory({ owner: requestScope.address, page: data.pages }) }
        }
        const last = page === data.pages ? data : await lastPage!.answer
        if (!active() || recheckUnopened()) return
        if (last.index.indexedSlot !== slot || last.total !== data.total) {
          if (retried || !readsLeft)
            throw new Error("Ownership changed while checking the last page")
          lastPage = undefined
          invalidateOwnedInventory()
          return load(readsLeft, true)
        }
        if (last.items.length === 1 && last.items[0].serial === pending.serial)
          pending.emptyLastAt = slot
      }
      if (pending?.emptyLastAt === slot && singleLast) data = { ...data, pages: data.pages - 1 }
      if (page > data.pages) {
        if (retried || !readsLeft) throw new Error("Ownership changed while checking the last page")
        return go(data.pages, readsLeft)
      }
      schedule?.(data.index)
      const key = ({ items, pages }: Inventory) =>
        [pages, items.map(({ serial }) => serial).filter((id) => id !== pending?.serial)].join()
      if (pending && typeof coins.list !== "string" && key(coins.list) === key(data)) return
      const focused = document.activeElement?.closest<HTMLElement>("#p-coins li[data-serial]")
        ?.dataset.serial
      coins = { page, list: data }
      showCoins()
      if (focused) {
        const card =
          coinsBox!.querySelector<HTMLButtonElement>(`li[data-serial="${focused}"] .prize`) ??
          coinsTab
        card?.focus({ preventScroll: true })
      }
      if (pageFocus && document.activeElement === coinsTab) {
        const control =
          coinsBox!.querySelector<HTMLButtonElement>(".pager button:enabled") ?? coinsTab
        if (control) {
          control.focus({ preventScroll: true })
          const { top, bottom } = control.getBoundingClientRect()
          if (top < 0 || bottom > window.innerHeight) control.scrollIntoView({ block: "nearest" })
        }
      }
      pageFocus = false
    } catch {
      if (!active() || recheckUnopened()) return
      pageFocus = false
      if (lastPage) invalidateOwnedInventory()
      lastPage = undefined
      if (checkingLast && typeof coins.list !== "string")
        return schedule?.({ ...coins.list.index, refreshing: true })
      if (data) schedule?.({ ...data.index, running: false, refreshing: false })
      coins = { page, list: "unreadable" }
      showCoins()
    }
  }

  function showWaitingPanels() {
    showCoins()
    pullsBox!.replaceChildren(pullsPlaceholder.cloneNode(true))
  }

  const off = onSession((s) => {
    const current = walletScope()
    if (current && current === scope) {
      showAccountReconnect(s.wallet)
      return
    }
    const next = s.ready ? current : null
    if (scope) {
      scope = null
      reconnectButton = undefined
      historySheet?.dispose()
      historySheet = null
      polling?.abort()
      ticketRead?.abort()
      schedule = undefined
      unopened = undefined
      coins = { page: 1, list: "loading" }
      start()
    }
    if (!next) {
      walletCard = undefined
      if (!s.ready) {
        if (walletBox.querySelector(".wallet-id .sk")) return
        reconnectButton = undefined
        connectionNotice?.()
        const placeholder = walletPlaceholder.cloneNode(true) as HTMLElement
        const locale = display().locale
        for (const label of placeholder.querySelectorAll<HTMLElement>("[data-copy]"))
          label.textContent = message(label.dataset.copy!, locale)
        if (new URLSearchParams(location.search).has("lang")) relabelLinks(placeholder, locale)
        drawCost = placeholder.querySelector<HTMLElement>("#profile-draw-cost")!
        walletBox.replaceChildren(placeholder)
        showWaitingPanels()
        return
      }
      if (s.wallet.kind === "unselected" || s.wallet.kind === "connecting") {
        showReconnect(s.wallet.kind === "connecting")
        return
      }
      reconnectButton = undefined
      connectionNotice?.()
      const wait = s.wallet.kind === "creating"
      walletBox.replaceChildren(
        h(
          "div",
          {},
          h("p", { className: "wallet-address" }, wait ? "Creating your wallet…" : "Not signed in"),
          h(
            "p",
            { className: "wallet-sub" },
            wait ? "One moment." : "Sign in with email, Google or a Solana wallet.",
          ),
        ),
        wait ? "" : signInButton(),
      )
      if (wait) showWaitingPanels()
      else {
        coinsBox.replaceChildren(empty("Sign in to see your coins", signInButton()))
        pullsBox.replaceChildren(empty("Sign in to see your pulls", signInButton()))
      }
      return
    }
    scope = next
    reconnectButton = undefined
    connectionNotice?.()
    page = 1
    polling = new AbortController()
    schedule = indexPoll(load, polling.signal)
    showWallet(next, AbortSignal.any([signal, polling.signal]))
    showAccountReconnect(s.wallet)
    const record = savedPurchases(next.address)
    setUnopened(record)
    showCoins()
    showPulls(record)
    void load()
    void savedPurchasesReady(next.address)
      .catch(() => {})
      .then(() => {
        if (scope === next) recheckUnopened()
      })
    void readBalance(next.address, true, { signal }).catch(() => {})
  })
  signal.addEventListener(
    "abort",
    () => {
      off()
      polling?.abort()
      historySheet?.dispose()
      connectionNotice?.()
    },
    { once: true },
  )
}
