// What the purchase panel says. Pure: src/gacha/purchase.ts moves the state, src/edition/purchase-panel.ts draws it.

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

/** What the last purchase left behind. Its sentence stays until the next press. */
export type Aftermath =
  | { kind: "refused" }
  | { kind: "cancelled" }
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

export type PurchaseView = {
  step: PurchaseStep
  look: Look
  label: string
  description: string
  signature?: string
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

/** The full text of what the ready state says in short, for the end of a proof. */
export const proofLimits =
  "If a draw isn’t completed in time, only the price is refunded. Luster could stop a draw after seeing its result, and the proof can’t rule this out."

const refusal = "You weren’t charged for the draw, but a network fee may have been charged."

function refusedDescription(step: PurchaseStep) {
  switch (step) {
    case "ready":
      return "You can draw now. No payment was made earlier."
    case "unreadable":
      return "Can’t check now. " + refusal
    default:
      return refusal
  }
}

function describe(step: PurchaseStep, paid: number) {
  switch (step) {
    case "ready":
      return "Unfinished draws refund the price only. Luster could stop a draw after seeing its result."
    case "busy":
      return "You can draw here when it finishes."
    case "soldOut":
      return "All 100 coins have been drawn."
    case "notOpen":
      return "You can draw here once it opens."
    case "unreadable":
    case "checking":
      return "We can’t tell if you can draw right now."
    case "preparing":
    case "wallet":
      return ""
    case "confirming":
      return "Waiting for purchase confirmation."
    case "drawing":
      return "Purchase confirmed. Waiting for the result."
    case "resultUnknown":
    case "checkingResult":
      return "We can’t confirm the result yet. Checking again won’t charge you."
    case "refunding":
      return `The draw didn’t finish in time. Returning ${sol(paid)} to you.`
  }
}

export function purchaseView(state: PurchaseState): PurchaseView {
  const { own, after } = state
  const step = stepOf(state)
  const [look, label] = buttons[step]
  const view = { step, look, label }
  if (own) return { ...view, description: describe(step, own.paid), signature: own.signature }
  if (after?.kind === "cancelled")
    return { ...view, description: "Signature cancelled. Nothing was sent." }
  if (after?.kind === "refunded")
    return {
      ...view,
      description: `${sol(after.paid)} was returned to your wallet. Network costs aren’t refunded.`,
      signature: after.signature,
    }
  if (after?.kind === "refused" && step !== "checking")
    return { ...view, description: refusedDescription(step) }
  return { ...view, description: describe(step, 0) }
}

const amount = (lamports: number, options: Intl.NumberFormatOptions) =>
  (lamports / 1e9).toLocaleString("en-US", { useGrouping: false, ...options })
/** The exact amount: a price or a refund. */
export const solAmount = (lamports: number) => amount(lamports, { maximumFractionDigits: 9 })
export const sol = (lamports: number) => solAmount(lamports) + " SOL"
/** The network cost moves with the chain's rates, so it shows two digits and says "about". */
export const aboutSol = (lamports: number) =>
  `≈${amount(lamports, { maximumSignificantDigits: 2 })} SOL`
