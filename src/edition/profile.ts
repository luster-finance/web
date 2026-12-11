// Profile: the signed-in wallet, the Edition V3 coins it holds (from the index) and the pulls made in this
// browser. The page is server-rendered (src/profile-page.tsx); this module fills its placeholders.
import { clusters } from "../catalog.ts"
import { prizeOf } from "../gacha/prizes.ts"
import { displayYen as yen, setText } from "../i18n/browser"
import { asset } from "../inventory/v3.ts"
import { onSession, signIn, signOut } from "../privy.ts"
import { h, loads, lock, pad2, timeElement } from "../ui.ts"
import { inventory, readAfterRun } from "../v3/api.ts"
import type { Asset } from "../v3/types"
import { addressLink, errorBox, tierLabel, txLink } from "../v3/view.ts"
import { openCoin } from "./coin-sheet.ts"
import { resultCard, thumb, type ResultView } from "./machine.ts"
import { openSheet, type Sheet } from "./sheet.ts"

type Pull = ResultView & { indexedSlot?: number | null; at?: number }

async function solBalance(address: string) {
  try {
    const response = await fetch(clusters.devnet.rpc, {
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
const toMarket = () => h("a", { className: "btn btn-primary", href: "/" }, "Draw a coin")
const signInButton = () =>
  h(
    "button",
    { type: "button", className: "btn btn-primary", onclick: () => signIn().catch(() => {}) },
    "Sign in",
  )

function coinCard(item: Asset) {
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
        onclick: () => openCoin(item.serial),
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
      h("span", { className: "prize-name" }, item.metadata?.name ?? item.name ?? coin.name),
      h(
        "span",
        { className: "prize-row" },
        h("span", { className: "prize-left" }, "#" + pad2(item.serial)),
        h("b", { dataset: { jpy: String(prize.valueJpy) } }, yen(prize.valueJpy)),
      ),
    ),
  )
}

export default function profile() {
  const walletBox = document.getElementById("p-wallet"),
    coinsBox = document.getElementById("p-coins"),
    pullsBox = document.getElementById("p-pulls")
  if (!walletBox || !coinsBox || !pullsBox) return
  let historySheet: Sheet | null = null,
    address: string | null = null,
    page = 1
  const start = loads()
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

  function openPull(pull: Pull) {
    if (!pull.receipt || !pull.asset || !pull.randomness || (pull.owner && pull.owner !== address))
      return openCoin(pull.serial)
    const card = resultCard(pull, { slot: pull.indexedSlot ?? undefined }, null)
    historySheet = openSheet("Draw result", card)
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
                    pull.name ?? asset(pull.serial).name,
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
    if (!wallet || !coinsBox!.isConnected) return
    try {
      const data = await inventory({ owner: wallet, page, limit: 20 })
      if (!current() || wallet !== address) return
      // A transfer can remove the current page; show the last page that still exists rather than "No coins yet".
      if (data.total && page > data.pages) return go(data.pages)
      readAfterRun(data.index, load)
      coinsBox!.replaceChildren(
        data.items.length
          ? h("ul", { className: "prizes" }, data.items.map(coinCard))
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
      if (current() && wallet === address) coinsBox!.replaceChildren(errorBox(error, load))
    }
  }

  onSession((s) => {
    if (!s.ready) return
    if (!s.authenticated || s.wallet?.address !== address) {
      historySheet?.close()
      historySheet = null
    }
    if (!s.authenticated || !s.wallet) {
      address = null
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
    if (s.wallet.address === address) return
    const wallet = s.wallet
    address = wallet.address
    page = 1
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
