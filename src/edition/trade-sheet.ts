// The trade dialogs of the coin detail: buy, list and edit, delist, make, cancel and accept an offer. Each one
// shows what will move (price, the market's fee, the creators' royalty, what the seller keeps) before the wallet
// is asked to sign, then follows the transaction: confirm in wallet, sending, confirming, done or a plain reason.
import { emit, receipt as analyticsReceipt } from "../analytics/browser"
import { asset as coinOf } from "../inventory/metadata.ts"
import { txLink } from "../inventory/view.ts"
import { bps, parseSol, sol, split } from "../market/fees.ts"
import type { PendingTrade, Quote, TradeAction } from "../market/trade.ts"
import type { ListingView, MarketPolicy, OfferView } from "../market/types"
import { h } from "../ui.ts"
import { thumb } from "./machine.ts"
import { openSheet } from "./sheet.ts"

export interface TradeView {
  serial: number
  policy: MarketPolicy
  /** The signed-in wallet. */
  wallet: string
  /** Called after a confirmed trade, so the opener can re-read even when the live feed is quiet. */
  onDone?: () => void
}
type Line = { label: string; value: string; minus?: boolean }
interface Spec {
  operation: TradeAction["kind"]
  kicker: string
  /** Asks for a price. Without it the dialog trades at `price`. */
  amount?: { label: string; initial?: string; hint?: string }
  price?: bigint
  /** Choices of validity in days, shortest first, and the one preselected. */
  days?: { choices: number[]; initial: number }
  /** Withdrawals stay possible while the market is paused. */
  whilePaused?: boolean
  refund?: boolean
  discloseFees?: boolean
  note?: string
  lines: (price: bigint, terms: Quote) => Line[]
  total: (price: bigint, terms: Quote) => { label: string; value: bigint }
  cta: (price: bigint | null) => string
  /** Seller actions use the same quote as their displayed minimum proceeds. */
  action: (price: bigint, days: number, shown: Quote) => TradeAction
  done: (price: bigint) => string
}

const STAGES = {
  check: "Checking the order on chain…",
  sign: "Confirm in your wallet…",
  send: "Sending…",
  confirm: "Confirming on Solana…",
}
const amount = (lamports: bigint) => `${sol(lamports)} SOL`
const daysLabel = (days: number) => (days === 1 ? "1 day" : `${days} days`)

// The same floor arithmetic as the program (src/market/fees.ts), on the fee and royalties read from the chain.
function costs(price: bigint, terms: Quote, minus = true) {
  const s = split(price, terms.feeBps, terms.royalties)
  const lines: Line[] = [
    { label: `Marketplace fee ${bps(terms.feeBps)}`, value: amount(s.fee), minus },
  ]
  if (terms.royalties?.creators.length)
    lines.push({
      label: `Creator royalty ${bps(terms.royalties.basisPoints)}`,
      value: amount(s.royalty),
      minus,
    })
  return { split: s, lines }
}

import { setText, textNode } from "../i18n/browser"
function tradeDialog(view: TradeView, asset: string, spec: Spec) {
  if (document.querySelector("dialog.sheet.narrow[open]")) return
  const coin = coinOf(view.serial)
  const [name, serial] = coin.name.split(/ (?=#\d+$)/)
  const lib = import("../market/trade.ts")
  let terms: Quote | null = null
  let days = spec.days?.initial ?? 0
  let busy = false
  let failed = false
  let pending: PendingTrade | null = null
  let notice: { text: string; tone: string; signature?: string } | null = null

  const input = spec.amount
    ? h("input", {
        type: "text",
        inputMode: "decimal",
        autocomplete: "off",
        placeholder: "0.00",
        value: spec.amount.initial ?? "",
        ariaLabel: spec.amount.label,
      })
    : null
  const dayChips = (spec.days?.choices ?? []).map((d) =>
    h(
      "button",
      {
        type: "button",
        className: "chip",
        ariaPressed: String(d === days),
        onclick: () => pick(d),
      },
      daysLabel(d),
    ),
  )
  const lines = h("dl", { className: "trade-lines", hidden: spec.discloseFees })
  const feeToggle = spec.discloseFees
    ? h(
        "button",
        {
          type: "button",
          className: "fee-toggle",
          ariaExpanded: "false",
          title: "Marketplace fee and creator royalty included",
        },
        "Includes fees",
      )
    : null
  if (feeToggle) {
    const toggle = feeToggle
    toggle.onclick = () => {
      const expanded = toggle.getAttribute("aria-expanded") !== "true"
      toggle.setAttribute("aria-expanded", String(expanded))
      setText(toggle, expanded ? "Hide fees" : "Includes fees")
      paint()
    }
  }
  const total = h("p", { className: "trade-total" })
  const button = h("button", { type: "submit", className: "btn btn-primary btn-draw" })
  // One line of fixed minimum height above the button: the note about this action, or what just went wrong.
  const status = h("div", { className: "trade-status", role: "status" })
  const form = h(
    "form",
    { className: feeToggle ? "trade with-disclosure" : "trade", noValidate: true },
    h(
      "header",
      { className: "trade-head" },
      thumb(view.serial, 48),
      h(
        "div",
        {},
        h("p", { className: "trade-kicker" }, spec.kicker),
        h("h2", {}, name + (serial ? "\u00a0" : ""), serial ? h("span", {}, serial) : ""),
      ),
    ),
    input
      ? h(
          "label",
          { className: "trade-amount" },
          h("span", {}, spec.amount!.label),
          h("span", { className: "amount-box" }, input, h("b", {}, "SOL")),
          spec.amount!.hint ? h("small", {}, spec.amount!.hint) : "",
        )
      : "",
    dayChips.length
      ? h(
          "div",
          { className: "trade-days", role: "group", ariaLabel: "Valid for" },
          h("span", {}, "Valid for"),
          dayChips,
        )
      : "",
    total,
    feeToggle
      ? h(
          "div",
          { className: "fee-summary" },
          feeToggle,
          h("div", { className: "fee-detail" }, lines, h("span", {}, "Network fee extra")),
        )
      : lines,
    status,
    button,
  )

  const price = () => spec.price ?? (input ? parseSol(input.value) : null)
  function pick(next: number) {
    if (busy) return
    days = next
    dayChips.forEach((chip, i) =>
      chip.setAttribute("aria-pressed", String(spec.days!.choices[i] === days)),
    )
  }
  const row = (line: Line | { label: string; value: null }) =>
    h(
      "div",
      {},
      h("dt", {}, line.label),
      h(
        "dd",
        { className: line.value == null ? "sk" : "" },
        line.value == null
          ? "0.0000 SOL"
          : ("minus" in line && line.minus ? "− " : "") + line.value,
      ),
    )
  function paint() {
    const p = price()
    let quoteError: string | null = null
    try {
      if (terms) {
        const t = spec.total(p ?? 0n, terms)
        const text = p ? amount(t.value) : "—"
        lines.replaceChildren(
          ...spec
            .lines(p ?? 0n, terms)
            .map((line) => (p ? row(line) : h("div", {}, h("dt", {}, line.label)))),
        )
        if (feeToggle) lines.hidden = feeToggle.getAttribute("aria-expanded") !== "true"
        total.replaceChildren(
          h("span", {}, t.label),
          h("b", { className: !p ? "muted-total" : text.length > 14 ? "long" : "" }, text),
        )
      } else {
        lines.replaceChildren(row({ label: "Marketplace fee", value: null }))
        total.replaceChildren(h("span", {}, "Total"), h("b", { className: "sk" }, "0.0000 SOL"))
      }
    } catch (error) {
      quoteError =
        error instanceof Error ? error.message : "The trade amounts could not be calculated."
      lines.replaceChildren()
      total.replaceChildren(h("b", { className: "muted-total" }, "—"))
    }
    const message = quoteError ? { text: quoteError, tone: "error", signature: undefined } : notice
    status.replaceChildren(
      message
        ? h(
            "p",
            {
              className: "notice " + message.tone,
              role: message.tone === "error" ? "alert" : undefined,
            },
            message.text,
            message.signature ? [" ", txLink(message.signature, "View transaction")] : "",
          )
        : spec.note
          ? h("p", { className: "fine" }, spec.note)
          : "",
    )
    status.hidden = !message && !spec.note
    if (feeToggle) feeToggle.parentElement!.hidden = !!message && message.tone !== "warn"
    button.disabled =
      busy || (!pending && (!!quoteError || !terms || (!spec.whilePaused && terms.paused) || !p))
    button.classList.toggle("loading", busy)
    if (!busy) setText(button, pending ? "Check transaction" : failed ? "Try again" : spec.cta(p))
    if (input) input.disabled = busy || !!pending
    for (const chip of dayChips) chip.disabled = busy || !!pending
  }

  input?.addEventListener("input", () => {
    // Preserve the entered amount; an invalid value cannot be signed.
    paint()
  })
  function complete(signature: string, title: string) {
    analyticsReceipt("confirm", spec.operation, signature)
    const height = sheet.body.getBoundingClientRect().height
    sheet.body.replaceChildren(
      h(
        "div",
        { className: "trade trade-done" },
        h(
          "div",
          { className: "trade-receipt" },
          h(
            "div",
            { className: "trade-success-title" },
            h("span", { className: "trade-check", ariaHidden: "true" }, "✓"),
            h("h2", {}, title),
          ),
          h(
            "p",
            { className: "fine", role: "status" },
            "Confirmed on Solana. ",
            txLink(signature, "View transaction"),
          ),
        ),
        h(
          "button",
          { type: "button", className: "btn btn-primary btn-draw", onclick: () => sheet.close() },
          "Done",
        ),
      ),
    )
    sheet.body.style.minHeight = `${height}px`
    busy = false
    view.onDone?.()
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault()
    const p = price()
    if (busy || !terms || !p || (!pending && terms.paused && !spec.whilePaused)) return
    busy = true
    failed = false
    notice = null
    paint()
    const { trade, explain, TermsChanged, PendingTrade } = await lib
    try {
      if (pending) {
        setText(button, STAGES.confirm)
        const previous = pending
        // A second tab may reconcile this receipt or start a new trade while this dialog is open.
        const signature = await navigator.locks.request(previous.key, previous.check)
        complete(signature, previous.receipt ?? "Previous transaction confirmed")
        return
      }
      const result = await trade(
        spec.action(p, days, terms),
        view.policy,
        view.wallet,
        (stage) => {
          button.replaceChildren(
            h("span", { className: "spinner", ariaHidden: "true" }),
            textNode(STAGES[stage]),
          )
        },
        terms,
        spec.done(p),
      )
      complete(result.signature, result.receipt)
    } catch (error) {
      pending = error instanceof PendingTrade ? error : null
      console.error(error)
      const reason = explain(error)
      // The fee or royalty moved: show the new breakdown and wait for the seller to confirm it. Nothing was signed.
      const changed = error instanceof TermsChanged
      if (changed) {
        try {
          terms = await (await lib).terms(view.policy, asset)
        } catch (refreshError) {
          terms = null
          notice = {
            text: explain(refreshError).text + " Reopen to refresh the quote.",
            tone: "error",
          }
          busy = false
          paint()
          return
        }
      }
      failed = !reason.cancelled && !changed && !(error instanceof PendingTrade)
      busy = false
      notice =
        error instanceof PendingTrade
          ? {
              text: error.message,
              tone: "warn",
              signature: error.signature,
            }
          : { text: reason.text, tone: reason.cancelled ? "" : changed ? "warn" : "error" }
      paint()
    }
  })

  const sheet = openSheet(`${spec.kicker}: ${coin.name}`, form, undefined, () => !busy)
  emit("operation_start", { operation: spec.operation, transaction_mode: "on_chain" })
  sheet.dialog.classList.add("narrow")
  paint()
  input?.focus()
  lib
    .then(async (m) =>
      spec.refund ? { ...view.policy, royalties: null } : m.terms(view.policy, asset),
    )
    .then((t) => {
      terms = t
      if (t.paused && !spec.whilePaused)
        notice = {
          text: "Trading is paused. Listings and offers can still be withdrawn.",
          tone: "warn",
        }
      paint()
    })
    .catch((error: unknown) => {
      console.error(error)
      notice = {
        text: error instanceof Error ? error.message : "The trade details could not be loaded.",
        tone: "error",
      }
      paint()
    })
}

export function openBuy(view: TradeView, listing: ListingView) {
  tradeDialog(view, listing.asset, {
    operation: "buy",
    kicker: "Buy now",
    price: BigInt(listing.price),
    discloseFees: true,
    lines: (price, terms) => [
      {
        label: "Fee " + bps(terms.feeBps) + " ·",
        value: amount(split(price, terms.feeBps, terms.royalties).fee),
      },
      { label: "Royalty", value: amount(split(price, terms.feeBps, terms.royalties).royalty) },
    ],
    total: (price) => ({ label: "You pay", value: price }),
    cta: () => `Buy for ${amount(BigInt(listing.price))}`,
    action: () => ({ kind: "buy", listing }),
    done: () => `${coinOf(view.serial).name} is yours`,
  })
}

/** Lists a coin the wallet holds, or changes the price of its own listing when `existing` is given. */
export function openList(view: TradeView, asset: string, existing?: ListingView | null) {
  tradeDialog(view, asset, {
    operation: existing ? "reprice" : "list",
    kicker: existing ? "Edit price" : "List for sale",
    amount: { label: "Price", initial: existing ? sol(existing.price).replaceAll(",", "") : "" },
    days: { choices: [7, 30, 90], initial: 30 },
    lines: (price, terms) => costs(price, terms).lines,
    total: (price, terms) => ({ label: "You receive", value: costs(price, terms).split.proceeds }),
    note: existing ? "The coin stays in escrow." : "Delist to reclaim the coin, even after expiry.",
    cta: (price) =>
      price ? `${existing ? "Update to" : "List for"} ${amount(price)}` : "Enter a price",
    action: (price, days, shown) => {
      const { proceeds: minProceeds } = split(price, shown.feeBps, shown.royalties)
      return existing
        ? { kind: "reprice", listing: existing, price, minProceeds, days }
        : { kind: "list", asset, price, minProceeds, days }
    },
    done: (price) => `${existing ? "Price updated to" : "Listed for"} ${amount(price)}`,
  })
}

export function openDelist(view: TradeView, listing: ListingView) {
  tradeDialog(view, listing.asset, {
    operation: "delist",
    kicker: "Delist",
    price: BigInt(listing.price),
    whilePaused: true,
    lines: (price) => [
      { label: listing.expired ? "Expired at" : "Listed at", value: amount(price) },
    ],
    total: () => ({ label: "You pay", value: 0n }),
    note: "The coin returns to your wallet, together with the listing's rent.",
    cta: () => "Delist and return the coin",
    action: () => ({ kind: "delist", listing }),
    done: () => "Delisted. The coin is back in your wallet",
  })
}

export function openOffer(view: TradeView, asset: string, listing?: ListingView | null) {
  tradeDialog(view, asset, {
    operation: "offer",
    kicker: "Make offer",
    amount: {
      label: "Your offer",
      hint: listing && !listing.expired ? `Listed at ${amount(BigInt(listing.price))}` : undefined,
    },
    days: { choices: [1, 7, 30], initial: 7 },
    lines: () => [],
    total: (price) => ({ label: "Held in escrow", value: price }),
    note: "Cancel to reclaim your SOL, even after expiry.",
    cta: (price) => (price ? `Offer ${amount(price)}` : "Enter an amount"),
    action: (price, days) => ({ kind: "offer", asset, price, days }),
    done: (price) => `Offer of ${amount(price)} placed`,
  })
}

export function openCancel(view: TradeView, offer: OfferView) {
  tradeDialog(view, offer.asset, {
    operation: "cancel",
    kicker: "Cancel offer",
    refund: true,
    price: BigInt(offer.price),
    whilePaused: true,
    lines: () => [],
    total: (price) => ({ label: "Returns to you", value: price }),
    note: offer.expired ? "This offer expired. Cancelling it returns the SOL." : undefined,
    cta: () => "Cancel offer and refund",
    action: () => ({ kind: "cancel", offer }),
    done: (price) => `Offer cancelled. ${amount(price)} refunded`,
  })
}

/** `listing` is the seller's own listing of this coin, if any: accepting returns it and settles in one step. */
export function openAccept(view: TradeView, offer: OfferView, listing: ListingView | null) {
  tradeDialog(view, offer.asset, {
    operation: "accept",
    kicker: "Accept offer",
    price: BigInt(offer.price),
    lines: (price, terms) => costs(price, terms).lines,
    total: (price, terms) => ({ label: "You receive", value: costs(price, terms).split.proceeds }),
    note: listing ? "Accepting also closes your listing." : "The coin goes to the bidder.",
    cta: () => `Accept ${amount(BigInt(offer.price))}`,
    action: (price, _days, shown) => ({
      kind: "accept",
      offer,
      listing,
      minProceeds: split(price, shown.feeBps, shown.royalties).proceeds,
    }),
    done: (price) => `Sold for ${amount(price)}`,
  })
}
