import { copyButton } from "../copy-button.ts"
// Profile: the signed-in wallet, the Edition V3 coins it holds (from the index) and the pulls made in this
// browser. The page is server-rendered (src/profile-page.tsx); this module fills its placeholders.
import { prizeOf } from "../gacha/prizes.ts"
import { displayYen as yen, setText } from "../i18n/browser"
import { asset, coinDisplayName } from "../inventory/v3.ts"
import { onSession, signIn } from "../privy.ts"
import { h, loads, lock, timeElement } from "../ui.ts"
import { indexPoll, inventory } from "../v3/api.ts"
import type { Asset } from "../v3/types"
import { addressLink, errorBox, tierLabel, txLink } from "../v3/view.ts"
import { walletScope } from "../wallet-scope"
import { openCoin } from "./coin-sheet.ts"
import { feeReserve, openDeposit, readBalance, solBalance, walletBalance } from "./deposit"
import { openResultSheet, resultCard, thumb, type ResultView } from "./machine.ts"
import type { Sheet } from "./sheet.ts"

type Pull = ResultView & { indexedSlot?: number | null; at?: number }

// Draws are saved per wallet by the draw on Market (`luster-v3:<pool>:<wallet>`).
function pullsOf(wallet: string): Pull[] {
  try {
    const key = Object.keys(localStorage).find(
      (k) => k.startsWith("luster-v3:") && k.endsWith(wallet),
    )
    return (key && JSON.parse(localStorage.getItem(key) ?? "null")?.draws) || []
  } catch {
    return []
  }
}

// Small type on purpose: the largest text of the first view stays the server-rendered heading.
const empty = (title: string, action: Node) =>
  h("div", { className: "empty" }, h("p", {}, title), action)
// Secondary: the wallet card above already holds the page's one primary action.
const toMarket = () => h("a", { className: "btn btn-secondary", href: "/" }, "Draw a coin")
const signInButton = () =>
  h(
    "button",
    { type: "button", className: "btn btn-primary", onclick: () => signIn().catch(() => {}) },
    "Sign in",
  )

function coinCard(item: Asset, open: (serial: number) => void) {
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
        dataset: { tier: prize.tier },
        onclick: () => open(item.serial),
      },
      tierLabel(prize.tier, prize.tierName),
      h(
        "span",
        { className: "prize-img" },
        h("img", {
          src: `/inventory/v3/images/${coin.image}`,
          srcset: `/images/coins/${coin.design}-320.webp 320w, /inventory/v3/images/${coin.image} 600w`,
          sizes: "(max-width: 767px) 34vw, 180px",
          alt: "",
          width: 320,
          height: 320,
        }),
      ),
      h("span", { className: "prize-name" }, coinDisplayName(coin)),
      h(
        "span",
        { className: "prize-row" },
        h("span", { className: "prize-left" }),
        h("b", { dataset: { jpy: String(prize.valueJpy) } }, yen(prize.valueJpy)),
      ),
    ),
  )
}

export default function profile(signal: AbortSignal) {
  const walletBox = document.getElementById("p-wallet"),
    coinsBox = document.getElementById("p-coins"),
    pullsBox = document.getElementById("p-pulls")
  if (!walletBox || !coinsBox || !pullsBox) return
  // The server's coin cards with their words still to come, shown while a wallet's coins load.
  const placeholders = coinsBox.querySelector(".session-other .prizes")
  let historySheet: Sheet | null = null,
    address: string | null = null,
    page = 1
  let scope: ReturnType<typeof walletScope> = null
  let polling: AbortController | undefined
  let schedule: ReturnType<typeof indexPoll> | undefined
  let balanceSlot: HTMLElement | undefined
  let addButton: HTMLElement | undefined
  let drawLink: HTMLElement | undefined
  // The next step is the one filled button: Add SOL while the balance cannot pay for a draw, Draw now once it
  // can. Both stay outlined until a balance arrives, so the fill never jumps between them. Only the fill changes.
  const lead = (step: "add" | "draw" | null) => {
    addButton?.classList.toggle("btn-primary", step === "add")
    addButton?.classList.toggle("btn-secondary", step !== "add")
    drawLink?.classList.toggle("btn-primary", step === "draw")
    drawLink?.classList.toggle("btn-secondary", step !== "draw")
  }
  const paintBalance = () => {
    if (!balanceSlot) return
    const value = walletBalance()
    balanceSlot.classList.toggle("sk", value === null)
    setText(balanceSlot, value === null ? "0.0000 SOL" : solBalance(value))
    lead(value === null ? null : value < feeReserve ? "add" : "draw")
  }
  document.addEventListener("luster-balance", paintBalance, { signal })
  const start = loads()
  const go = (to: number): void => {
    page = to
    lock(coinsBox)
    void load()
  }

  function showWallet(wallet: { address: string; label: string }) {
    balanceSlot = h("span")
    addButton = h(
      "button",
      {
        type: "button",
        className: "btn btn-secondary",
        onclick: (event: MouseEvent) => openDeposit(event),
      },
      "Add SOL",
    )
    drawLink = h(
      "a",
      { className: "btn btn-secondary", href: "/", dataset: { freeDraw: "" } },
      "Draw now",
    )
    paintBalance()
    walletBox!.replaceChildren(
      h(
        "div",
        { className: "wallet-summary" },
        h("p", { className: "wallet-label" }, "Balance"),
        h("p", { className: "wallet-balance", ariaLive: "polite" }, balanceSlot),
        h(
          "p",
          { className: "wallet-id" },
          addressLink(wallet.address),
          copyButton({
            value: wallet.address,
            isCurrent: () => !signal.aborted && address === wallet.address,
          }),
          h("span", { className: "wallet-network" }, "Devnet"),
        ),
      ),
      h("div", { className: "wallet-actions" }, addButton, drawLink),
    )
  }

  function openPull(pull: Pull) {
    if (!pull.receipt || !pull.asset || !pull.randomness || (pull.owner && pull.owner !== address))
      return openDetail(pull.serial)
    const card = resultCard(pull, { slot: pull.indexedSlot ?? undefined }, null)
    historySheet = openResultSheet(card)
  }

  function openDetail(serial: number) {
    historySheet = openCoin(serial, undefined, undefined, signal)
  }

  function showPulls(wallet: string) {
    const pulls = pullsOf(wallet)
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
                      onclick: () => openPull(pull),
                    },
                    coinDisplayName(asset(pull.serial)),
                  ),
                  h("br"),
                  tierLabel(prize.tier, prize.tierName),
                  h("small", { dataset: { jpy: String(prize.valueJpy) } }, yen(prize.valueJpy)),
                ),
                pull.at ? timeElement(Math.round(pull.at / 1000)) : "",
                pull.settleSig ? txLink(pull.settleSig, "Tx") : "",
              )
            }),
          )
        : empty("No pulls from this browser yet", toMarket()),
    )
  }

  async function load(): Promise<void> {
    // Bound to the wallet and page it was started for; a sign-out, wallet switch or newer page drops it.
    const current = start()
    const wallet = address
    const requestScope = scope
    if (!wallet || signal.aborted || !coinsBox!.isConnected) return
    try {
      const data = await inventory({ owner: wallet, page, limit: 20 })
      if (signal.aborted || !current() || requestScope !== walletScope()) return
      // A transfer can remove the current page; show the last page that still exists rather than "No coins yet".
      if (data.total && page > data.pages) return go(data.pages)
      schedule?.(data.index)
      coinsBox!.replaceChildren(
        data.items.length
          ? h(
              "ul",
              { className: "prizes" },
              data.items.map((item) => coinCard(item, openDetail)),
            )
          : empty("No coins yet", toMarket()),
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
      if (!signal.aborted && current() && requestScope === walletScope())
        coinsBox!.replaceChildren(errorBox(error, load))
    }
  }

  const off = onSession((s) => {
    if (!s.ready && s.authenticated) return
    const next = walletScope()
    if (next !== scope || !s.authenticated) {
      historySheet?.close()
      historySheet = null
      polling?.abort()
    }
    if (!s.authenticated || !s.wallet) {
      if (!s.ready) return
      scope = null
      address = null
      balanceSlot = addButton = drawLink = undefined
      start()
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
      }
      return
    }
    if (next === scope) return
    scope = next
    const wallet = s.wallet
    address = wallet.address
    page = 1
    polling = new AbortController()
    schedule = indexPoll(load, polling.signal)
    showWallet(wallet)
    coinsBox.replaceChildren(
      h("p", { className: "sr-only", role: "status" }, "Loading…"),
      placeholders?.cloneNode(true) ?? "",
    )
    showPulls(wallet.address)
    void load()
    void readBalance(wallet.address).catch(() => {
      if (signal.aborted || walletScope() !== next || !balanceSlot) return
      balanceSlot.classList.remove("sk")
      setText(balanceSlot, solBalance(null))
      // Unknown balance: Draw now still leads, and opens Add SOL itself when the balance is short.
      lead("draw")
    })
  })
  signal.addEventListener(
    "abort",
    () => {
      off()
      polling?.abort()
      historySheet?.close()
    },
    { once: true },
  )
}
