// The purchase screens with sample data. Vite includes this module only in the pull request preview: it never calls
// an RPC or a wallet.
import { openResultSheet, pullRow, thumb } from "../../src/edition/machine"
import type { PackResult } from "../../src/edition/pack-reveal"
import { purchasePanel } from "../../src/edition/purchase-panel"
import { purchaseResultCard, type PurchaseResult } from "../../src/edition/purchase-result"
import { openSheet, type Sheet } from "../../src/edition/sheet"
import { blockCheck, type BlockCheck } from "../../src/gacha/block-check"
import { prizeOf } from "../../src/gacha/prizes"
import { purchaseFlow, type PurchaseServices } from "../../src/gacha/purchase"
import { sol, type Intake, type Pool, type PurchaseState } from "../../src/gacha/purchase-view"
import { asset, coinDisplayName } from "../../src/inventory/v3"
import { h } from "../../src/ui"
import { tierLabel } from "../../src/v3/view"
import {
  isScenario,
  sampleCost,
  drawPrice,
  scenarios,
  type Check,
  type Ending,
  type Refusal,
  type ScenarioName,
} from "./purchase-scenarios"

const never = new Promise<never>(() => {})
const unavailable = () => Promise.reject(new Error("Sample read failure"))
const after = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const saved = "8xKqW2nVdR5tYbJ7mPcLs9fHgA4eUzQxN6oTi1Bk3fPz"
const sample: PurchaseResult = {
  serial: 1,
  poolBefore: 88,
  buyer: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
  ticket: "9pQmZ4vYcN8sKdE2wXbT6hRfL3gJuA7yPnMoV5iC4RtZ",
  blockValue: saved,
  slot: 531_963_436,
}

/** What two providers answer in each sample, compared by the same rule as a real purchase. */
function sampleCheck(check: Check): BlockCheck {
  const other = "Hb2vQ7mXeT9sNcRd4yKpLf6gWjA3uZ8oViB5n1tYxW9Lk"
  switch (check) {
    case "checking":
      return { kind: "checking" }
    case "matched":
      return blockCheck(saved, [saved, saved])
    case "unchecked":
      return blockCheck(saved, [saved, null])
    case "mismatched":
      return blockCheck(saved, [other, other])
  }
}

function params() {
  const query = new URLSearchParams(location.search)
  return {
    scenario: query.get("purchase"),
    check: query.get("check") as Check | null,
    refused: query.get("refused") as Refusal | null,
    ending: (query.get("ending") ?? "delivered") as Ending,
    price: Number(query.get("price")) || drawPrice,
    paid: Number(query.get("paid")) || undefined,
  }
}

/** Stands in for the wallet. Closing it is a cancelled signature. */
function approve(price: number, signal: AbortSignal) {
  const approval = Promise.withResolvers<boolean>()
  const choose = (value: boolean) => {
    approval.resolve(value)
    sheet.close()
  }
  const sheet = openSheet(
    "Simulated wallet approval",
    [
      h("p", {}, "No transaction is sent."),
      h("p", {}, `Purchase price: ${sol(price)}`),
      h(
        "button",
        { type: "button", className: "btn btn-primary", onclick: () => choose(true) },
        "Approve once",
      ),
      h(
        "button",
        { type: "button", className: "btn btn-secondary", onclick: () => choose(false) },
        "Cancel",
      ),
    ],
    {
      title: "Simulated wallet approval",
      // The answer is final: a tap on the draw button during the exit must not reopen this request.
      opener: null,
      onClose() {
        signal.removeEventListener("abort", dispose)
        approval.resolve(false)
      },
    },
  )
  const dispose = () => sheet.dispose()
  signal.addEventListener("abort", dispose, { once: true })
  return approval.promise
}

type Chain = { pool: Pool; intake: Intake; cost: number | null }

/** Reads and one purchase against a sample chain. Only an approved sample purchase or a test moves it. */
function sampleServices(
  start: Partial<PurchaseState>,
  chain: Chain,
  { refused, ending, price, paid = price }: ReturnType<typeof params>,
  action: HTMLElement,
  signal: AbortSignal,
): PurchaseServices<PurchaseResult> {
  let approvedAt: number | undefined
  let signatures = 0
  let refusals = 0
  const answer = <T extends string>(value: T) =>
    value === "unreadable" ? unavailable() : Promise.resolve(value as Exclude<T, "unreadable">)
  const count = () => {
    action.dataset.signatures = String(signatures)
  }
  count()
  return {
    readPool: () => (start.checking ? never : answer(chain.pool)),
    readIntake: () => answer(chain.intake),
    async readCost() {
      await after(300)
      return chain.cost ?? unavailable()
    },
    async buy({ walletOpens, signed }) {
      await after(600)
      if (ending === "unprepared") return "unprepared"
      walletOpens()
      signatures++
      count()
      if (!(await approve(paid, signal))) return "cancelled"
      action.dataset.purchase = `sample-${signatures}`
      signed(String(signatures + 1).repeat(88))
      await after(1_200)
      if (refused && refusals < (refused === "twice" ? 2 : 1)) {
        refusals++
        if (refused === "sold-out") chain.pool = "soldOut"
        if (refused === "not-open") chain.pool = "notOpen"
        if (refused === "unreadable") chain.pool = "unreadable"
        if (refused === "busy") {
          chain.pool = "busy"
          void after(8_000).then(() => (chain.pool = "open"))
        }
        return "refused"
      }
      approvedAt = Date.now()
      return "sent"
    },
    async readPurchase() {
      if (approvedAt === undefined) {
        if (start.checking) return never
        if (start.own!.unread) return unavailable()
        return { stage: start.own!.stage }
      }
      const elapsed = Date.now() - approvedAt
      if (elapsed < 2_000) return { stage: "sent" }
      if (ending === "unknown") return unavailable()
      if (elapsed < 5_000) return { stage: "drawing", paid }
      if (ending === "delivered") return { delivered: sample }
      if (elapsed < 9_000) return { stage: "refunding", paid }
      return { refunded: { paid, signature: "4".repeat(88) } }
    },
  }
}

/** The state a scenario starts in, at the price and the paid amount of the URL. */
function startOf(name: ScenarioName, { paid, price }: ReturnType<typeof params>) {
  const { state }: { state: Partial<PurchaseState> } = scenarios[name]
  const amount = paid ?? price
  return {
    ...state,
    cost: "cost" in state ? state.cost : sampleCost(),
    ...(state.own && { own: { ...state.own, paid: amount } }),
    ...(state.after?.kind === "refunded" && { after: { ...state.after, paid: amount } }),
  } satisfies Partial<PurchaseState>
}

export function mountPurchase({
  action,
  bar,
  priceBox,
  signal,
  beginOpening,
  dismissOpening,
  onStock,
}: {
  action: HTMLElement
  bar: HTMLElement
  priceBox: HTMLElement
  signal: AbortSignal
  beginOpening: (id: string, result: Promise<PackResult>) => void
  dismissOpening: () => void
  onStock: (soldOut: boolean) => void
}) {
  const options = params()
  let flow: ReturnType<typeof purchaseFlow<PurchaseResult>>
  let running: AbortController | undefined
  let chain: Chain
  let check: BlockCheck = { kind: "checking" }
  let card: ReturnType<typeof purchaseResultCard> | undefined
  let sheet: Sheet | undefined

  const show = purchasePanel({
    action,
    bar,
    priceBox,
    price: options.price,
    onDraw: () => void flow.draw(),
    onCheck: () => void flow.check(),
    onStock,
  })
  const again = () => {
    dismissOpening()
    sheet?.close()
    void flow.draw()
  }
  const renderCard = () => (card = purchaseResultCard(sample, check, again))
  const settle = (next: Check) => {
    check = sampleCheck(next)
    card?.showCheck(check)
  }

  function start(name: ScenarioName) {
    running?.abort()
    running = new AbortController()
    const scope = AbortSignal.any([signal, running.signal])
    const state = startOf(name, options)
    chain = {
      pool: state.pool ?? "open",
      intake: state.intake ?? "open",
      cost: state.cost === undefined ? sampleCost() : state.cost,
    }
    flow = purchaseFlow({
      services: sampleServices(state, chain, options, action, scope),
      price: options.price,
      start: state,
      onChange: show,
      onDelivered(result) {
        check = { kind: "checking" }
        beginOpening(
          result.ticket,
          Promise.resolve({ tier: prizeOf(result.serial).tier, renderCard }),
        )
        void after(4_000).then(() => settle(options.check ?? "matched"))
      },
      signal: scope,
    })
  }

  start(isScenario(options.scenario) ? options.scenario : "ready")
  if (options.check && !options.scenario) {
    check = sampleCheck(options.check)
    sheet = openResultSheet(renderCard(), { fullHeight: true, opener: null })
    signal.addEventListener("abort", () => sheet?.dispose(), { once: true })
  }
  // The tests walk through every state and answer, and move the sample chain, without loading the page again.
  document.addEventListener(
    "purchase-preview",
    (event) => {
      const { scenario, check, move } = (
        event as CustomEvent<{ scenario?: ScenarioName; check?: Check; move?: Partial<Chain> }>
      ).detail
      if (scenario) start(scenario)
      if (move) Object.assign(chain, move)
      if (check) settle(check)
    },
    { signal },
  )
}

/** One finished sample purchase in the list of pulls. A refunded purchase delivers nothing, so it adds no row. */
export function mountPulls(root: HTMLElement, signal: AbortSignal) {
  const { check } = params()
  if (!check) return
  const prize = prizeOf(sample.serial)
  let sheet: Sheet | undefined
  root.replaceChildren(
    h(
      "ul",
      { className: "rows" },
      pullRow({
        title: coinDisplayName(asset(sample.serial)),
        image: thumb(sample.serial),
        summary: [tierLabel(prize.tier, prize.tierName)],
        open(opener) {
          sheet = openResultSheet(purchaseResultCard(sample, sampleCheck(check)), { opener })
        },
      }),
    ),
  )
  signal.addEventListener("abort", () => sheet?.dispose(), { once: true })
}
