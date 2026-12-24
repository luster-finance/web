// What the purchase panel shows. The buyer's operation keeps the same button throughout.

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
  ticket?: string
  /** Repeated reads failed, so the page cannot tell how the purchase ended. */
  unread?: boolean
}

/** What the last purchase left behind, until the next press. */
export type Aftermath =
  | { kind: "refused"; reason?: "send" | "chain" | "expired" }
  | { kind: "cancelled" }
  | { kind: "busy" }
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
  /** Two refusals in a row or no quote. Keep the notice until the buyer presses again. */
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

export type PurchaseStep =
  | "ready"
  | "busy"
  | "soldOut"
  | "notOpen"
  | "unreadable"
  | "checking"
  | "preparing"
  | "wallet"
  | "confirming"
  | "drawing"
  | "resultUnknown"
  | "checkingResult"
  | "refunding"

/** Shown once, over the page. The same `about` again means the buyer has been told already. */
export type PurchaseNotice = {
  about:
    | "unread"
    | "unreadable"
    | "refused"
    | "expired"
    | "refunding"
    | "refunded"
    | "signatureTimeout"
    | "busy"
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
  look: "draw" | "blocked"
  label: string
  /** What the screen leaves out, for screen readers only. */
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

function speak({ own, after }: PurchaseState) {
  if (own) return ""
  if (after?.kind === "cancelled") return "Signature cancelled. Nothing was sent."
  if (after?.kind === "walletCancelled") return "Wallet not connected. Nothing was sent."
  return ""
}

function noticeOf({ own, after }: PurchaseState, step: PurchaseStep): PurchaseNotice | null {
  const again = (detail: string, canRetry = true) => ({
    detail: canRetry && step === "ready" ? detail + " You can draw again." : detail,
    detailWithoutRetry: detail,
  })
  if (own?.stage === "refunding" && !own.unread)
    return {
      about: "refunding",
      kind: "info",
      title: `Returning ${sol(own.paid)}`,
      detail: "The draw didn’t finish in time. Network costs aren’t refunded.",
      stays: true,
    }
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
      ...again("The draw didn’t finish in time. Network costs aren’t refunded."),
      stays: true,
      signature: after.signature,
    }
  if (after?.kind === "signatureTimeout")
    return {
      about: "signatureTimeout",
      kind: "info",
      title: "You weren’t charged for the draw",
      ...again(
        after.expired
          ? "The purchase didn’t go through."
          : "Your wallet didn’t respond, so we stopped the purchase.",
        !!after.canRetry,
      ),
      stays: true,
    }
  if (after?.kind === "refused")
    return {
      about: after.reason === "expired" ? "expired" : "refused",
      kind: "info",
      title: "You weren’t charged for the draw",
      ...again(
        after.reason === "expired"
          ? "The purchase didn’t go through."
          : "A network fee may have been charged.",
      ),
      stays: true,
    }
  if (after?.kind === "busy" && step === "busy")
    return {
      about: "busy",
      kind: "info",
      title: "Someone is drawing",
      detail: "You weren’t charged for the draw. Wait a moment, then draw again.",
      stays: false,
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
  const label =
    step === "soldOut" ? "All coins drawn" : step === "notOpen" ? "Not open now" : "Draw now"
  return {
    step,
    look: label === "Draw now" ? "draw" : "blocked",
    label,
    spoken: speak(state),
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
