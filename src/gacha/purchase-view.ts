// What the purchase panel says: the button on screen, a few words for screen readers, and a notice when something
// went wrong or was paid back. Pure: src/gacha/purchase.ts moves the state, src/edition/purchase-panel.ts shows it.

/** What the chain says about the pool, from the last read the page trusts. */
export type Pool = "open" | "busy" | "soldOut" | "notOpen" | "unreadable"
/** Whether Luster takes new purchases now. It can stop by itself while the pool is open on the chain. */
export type Intake = "open" | "paused" | "unreadable"

export type OwnPurchase = {
  /**
   * "preparing" until the wallet opens, "wallet" until the buyer signs, then what the chain reports. A stage this
   * page does not know is allowed.
   */
  stage: string
  /** Lamports this purchase paid, which can differ from the price the page offers now. */
  paid: number
  signature?: string
  /** Repeated reads failed, so the page cannot tell how the purchase ended. */
  unread?: boolean
}

/** What the last purchase left behind, until the next press. */
export type Aftermath =
  | { kind: "refused"; reason?: "send" | "chain" | "expired" }
  | { kind: "cancelled" }
  | { kind: "signatureTimeout"; expired?: boolean; canRetry?: boolean }
  | { kind: "expiredPress" }
  | { kind: "walletCancelled" }
  | { kind: "unprepared" }
  | { kind: "refunded"; paid: number; signature?: string }

export type PurchaseState = {
  pool: Pool
  intake: Intake
  /** Lamports the buyer pays besides the price. Undefined while the first answer is on its way, null when unreadable. */
  cost: number | null | undefined
  own: OwnPurchase | null
  after: Aftermath | null
  /** The buyer asked to check again and the answer has not arrived. */
  checking: boolean
  /** Two refusals in a row, or no quote: wait for the buyer to check instead of offering the same purchase again. */
  held: boolean
}

/** A press always reads again before the wallet opens, so the page can offer the draw until the first answer. */
export const initialPurchase: PurchaseState = {
  pool: "open",
  intake: "open",
  cost: undefined,
  own: null,
  after: null,
  checking: false,
  held: false,
}

/** draw starts a purchase, blocked and working take no press, check reads again without opening the wallet. */
export type Look = "draw" | "blocked" | "working" | "check"

const buttons = {
  ready: ["draw", "Draw now"],
  busy: ["blocked", "Someone is drawing"],
  soldOut: ["blocked", "All coins drawn"],
  notOpen: ["blocked", "Not open now"],
  unreadable: ["check", "Check again"],
  checking: ["working", "Checking…"],
  preparing: ["working", "Checking…"],
  wallet: ["working", "purchase.wallet"],
  confirming: ["working", "Checking purchase…"],
  drawing: ["working", "Drawing your coin…"],
  resultUnknown: ["check", "Check again"],
  checkingResult: ["working", "Checking…"],
  refunding: ["working", "Refunding…"],
} as const satisfies Record<string, readonly [Look, string]>
export type PurchaseStep = keyof typeof buttons

/** Shown once, over the page. The same `about` again means the buyer has been told already. */
export type PurchaseNotice = {
  about: "unread" | "unreadable" | "refused" | "refunded" | "signatureTimeout"
  kind: "error" | "info" | "success"
  title: string
  detail: string
  /** The detail to keep when a draw can no longer be offered. */
  detailWithoutRetry?: string
  /** Waits to be closed. The others leave by themselves. */
  stays: boolean
  /** The transaction the notice links to. */
  signature?: string
}

export type PurchaseView = {
  step: PurchaseStep
  look: Look
  label: string
  /** What the label leaves out, for screen readers only. */
  spoken: string
  notice: PurchaseNotice | null
}

const stages = new Map<string, PurchaseStep>([
  ["preparing", "preparing"],
  ["wallet", "wallet"],
  ["drawing", "drawing"],
  ["refunding", "refunding"],
])

/** The first match wins. Nothing covers the buyer's own purchase until it ends. */
function stepOf({ own, checking, pool, intake, cost, held }: PurchaseState): PurchaseStep {
  if (own?.unread) return checking ? "checkingResult" : "resultUnknown"
  if (own) return stages.get(own.stage) ?? "confirming"
  if (checking) return "checking"
  if (pool === "unreadable" || pool === "notOpen" || pool === "soldOut") return pool
  if (intake === "unreadable") return "unreadable"
  if (intake === "paused") return "notOpen"
  if (pool === "busy") return "busy"
  return cost === null || held ? "unreadable" : "ready"
}

/** The end of every proof. Nothing says it before a purchase. */
export const proofLimits =
  "If a draw isn’t completed in time, only the price is refunded. Luster could stop a draw after seeing its result, and the proof can’t rule this out."

function speak(step: PurchaseStep, { own, after }: PurchaseState) {
  // Nothing on screen says it, so only a screen reader needs to be told that the wallet is out of the way.
  if (!own && after?.kind === "cancelled") return "Signature cancelled. Nothing was sent."
  if (!own && after?.kind === "walletCancelled") return "Wallet not connected. Nothing was sent."
  switch (step) {
    case "busy":
      return "You can draw here when it finishes."
    case "soldOut":
      return "All 100 coins have been drawn."
    case "notOpen":
      return "You can draw here once it opens."
    case "confirming":
      return "Waiting for purchase confirmation."
    case "drawing":
      return "Purchase confirmed. Waiting for the result."
    case "refunding":
      return `The draw didn’t finish in time. Returning ${sol(own!.paid)} to you.`
    default:
      return ""
  }
}

function noticeOf({ own, after }: PurchaseState, step: PurchaseStep): PurchaseNotice | null {
  if (own)
    return own.unread
      ? {
          about: "unread",
          kind: "info",
          title: "We can’t confirm the result yet",
          detail: "Checking again won’t charge you.",
          stays: true,
          signature: own.signature,
        }
      : null
  if (after?.kind === "refunded")
    return {
      about: "refunded",
      kind: "success",
      title: `${sol(after.paid)} returned`,
      detail: "The draw didn’t finish in time. Network costs aren’t refunded.",
      stays: true,
      signature: after.signature,
    }
  if (after?.kind === "signatureTimeout") {
    const detailWithoutRetry = after.expired
      ? "The purchase didn’t go through."
      : "Your wallet didn’t respond, so we stopped the purchase."
    return {
      about: "signatureTimeout",
      kind: "info",
      title: "You weren’t charged for the draw",
      detail:
        after.canRetry && step === "ready"
          ? after.expired
            ? "The purchase didn’t go through. You can draw again."
            : "Your wallet didn’t respond, so we stopped the purchase. You can draw again."
          : detailWithoutRetry,
      detailWithoutRetry,
      stays: true,
    }
  }
  if (after?.kind === "refused")
    // That the draw is free again is only true for now, so this one leaves by itself.
    return step === "ready"
      ? {
          about: "refused",
          kind: "info",
          title: "You can draw now",
          detail: "You weren’t charged for the earlier draw. A network fee may have been charged.",
          stays: false,
        }
      : {
          about: "refused",
          kind: "info",
          title: "You weren’t charged for the draw",
          detail: "A network fee may have been charged.",
          stays: true,
        }
  if (step === "unreadable" || after?.kind === "expiredPress" || after?.kind === "unprepared")
    return {
      about: "unreadable",
      kind: "error",
      title: "Can’t check now",
      detail: "You weren’t charged for the draw.",
      stays: true,
    }
  return null
}

export function purchaseView(state: PurchaseState): PurchaseView {
  const step = stepOf(state)
  const [look, label] = buttons[step]
  return {
    step,
    look,
    label,
    spoken: speak(step, state),
    notice: noticeOf(state, step),
  }
}

const amount = (lamports: number, options: Intl.NumberFormatOptions) =>
  (lamports / 1e9).toLocaleString("en-US", { useGrouping: false, ...options })
/** The exact amount: a price or a refund. */
export const solAmount = (lamports: number) => amount(lamports, { maximumFractionDigits: 9 })
export const sol = (lamports: number) => solAmount(lamports) + " SOL"
/** The network cost moves with the chain's rates, so it shows two digits and says "about". */
export const aboutSol = (lamports: number) =>
  `≈${amount(lamports, { maximumSignificantDigits: 2 })} SOL`
