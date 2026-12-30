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

/** What the last purchase left behind. A check keeps only a refusal, a refund or a signature timeout. */
export type Aftermath =
  | { kind: "refused"; reason?: "send" | "chain" | "expired" }
  | { kind: "cancelled" }
  | { kind: "busy" }
  /** `embedded` when the buyer signed in without a wallet, so they do not know the one that did not answer. */
  | { kind: "signatureTimeout"; expired?: boolean; embedded?: boolean; canRetry?: boolean }
  | { kind: "walletDidNotSign" }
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
  quoteIssue?: "paused" | "reload"
  rentReturns?: boolean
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
  | "reload"
  | "clockPaused"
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
    | "resultUnavailable"
    | "unreadable"
    | "refused"
    | "expired"
    | "refunding"
    | "refunded"
    | "signatureTimeout"
    | "busy"
    | "quoteIssue"
    | "walletDidNotSign"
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
function stepOf({
  own,
  checking,
  pool,
  intake,
  cost,
  held,
  quoteIssue,
}: PurchaseState): PurchaseStep {
  if (own?.unread) return checking ? "checkingResult" : "resultUnknown"
  if (own) return stages.get(own.stage) ?? "confirming"
  if (quoteIssue) return quoteIssue === "reload" ? "reload" : "clockPaused"
  if (checking) return "checking"
  if (pool === "soldOut") return pool
  if (intake === "paused") return "notOpen"
  if (pool === "unreadable" || pool === "notOpen") return pool
  if (intake === "unreadable") return "unreadable"
  if (pool === "busy") return "busy"
  return cost === null || held ? "unreadable" : "ready"
}

/** The claim about the network cost follows the public rollout on every Proof surface. */
export const proofLimits = (rentReturns: boolean) =>
  rentReturns
    ? "If a draw isn’t completed in time, the price is refunded. Account rent is returned after this draw’s accounts are closed. Network fees still apply. Luster could stop a draw after seeing its result, and the proof can’t rule this out."
    : "If a draw isn’t completed in time, only the price is refunded. Luster could stop a draw after seeing its result, and the proof can’t rule this out."

function speak({ own, after }: PurchaseState) {
  if (own) return ""
  if (after?.kind === "cancelled") return "Signature cancelled. Nothing was sent."
  if (after?.kind === "walletCancelled") return "Wallet not connected. Nothing was sent."
  return ""
}

function noticeOf(
  { own, after, quoteIssue, rentReturns }: PurchaseState,
  step: PurchaseStep,
): PurchaseNotice | null {
  const unfinished = rentReturns
    ? "The draw didn’t finish in time. Account rent is returned after this draw’s accounts are closed. You don’t need to do anything. Network fees still apply."
    : "The draw didn’t finish in time. Network costs aren’t refunded."
  const again = (detail: string, canRetry = true) => ({
    detail: canRetry && step === "ready" ? detail + " You can draw again." : detail,
    detailWithoutRetry: detail,
  })
  if (own?.stage === "refunding" && !own.unread)
    return {
      about: "refunding",
      kind: "info",
      title: `Returning ${sol(own.paid)}`,
      detail: unfinished,
      stays: true,
    }
  if (own)
    return own.unread
      ? {
          about: own.stage === "resultUnavailable" ? "resultUnavailable" : "unread",
          kind: "info",
          title:
            own.stage === "resultUnavailable"
              ? "Purchase confirmed. Result unavailable."
              : "We can’t confirm the result yet",
          detail: "Checking again won’t charge you.",
          stays: true,
          signature: own.signature,
        }
      : null
  if (quoteIssue)
    return {
      about: "quoteIssue",
      kind: "info",
      title:
        quoteIssue === "reload"
          ? "This page is out of date"
          : "Draws are paused because the network clock is behind.",
      detail:
        quoteIssue === "reload"
          ? "No payment was made."
          : "You weren’t charged for the draw. Wait a moment, then draw again.",
      stays: true,
    }
  if (after?.kind === "walletDidNotSign")
    return {
      about: "walletDidNotSign",
      kind: "info",
      title: "You weren’t charged for the draw",
      detail:
        "Luster runs on Solana Devnet. If your wallet shows insufficient SOL, switch it to Devnet. If it has no Devnet option, sign in with email instead (this uses a separate account).",
      stays: true,
    }
  if (after?.kind === "refunded")
    return {
      about: "refunded",
      kind: "success",
      title: `${sol(after.paid)} returned`,
      ...(rentReturns ? { detail: unfinished } : again(unfinished)),
      stays: true,
      signature: after.signature,
    }
  if (after?.kind === "signatureTimeout")
    return {
      about: "signatureTimeout",
      kind: "info",
      title: "You weren’t charged for the draw",
      ...again(
        after.expired || after.embedded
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
