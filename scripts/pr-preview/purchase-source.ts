// Stands in for src/edition/purchase-source.ts in the review builds (vite.config.ts): sample data and a simulated
// wallet. It never calls an RPC or signs.
import { readBalance } from "../../src/edition/deposit"
import { drawFunding, networkCost } from "../../src/edition/draw-balance"
import { openResultSheet } from "../../src/edition/machine"
import { purchaseResultCard } from "../../src/edition/purchase-result"
import type { PurchaseSource, PurchaseSourceOptions } from "../../src/edition/purchase-source"
import { clearPurchaseToast } from "../../src/edition/purchase-toast"
import { openSheet, type Sheet } from "../../src/edition/sheet"
import type { BlockCheck } from "../../src/gacha/block-check"
import { drawPrice } from "../../src/gacha/draw-price"
import type { PurchaseServices } from "../../src/gacha/purchase"
import type { PurchaseRecord, SavedPurchase } from "../../src/gacha/purchase-record"
import { beforeSigning } from "../../src/gacha/purchase-rpc"
import { sol, type Intake, type Pool, type PurchaseState } from "../../src/gacha/purchase-view"
import { h } from "../../src/ui"
import { onlyEmbeddedWallets } from "../../src/wallet-access"
import { firstTimeWallet, fixtureWallet } from "../design-review/data"
import { indexedPack, packCondition } from "./pack-conditions"
import {
  isDrawProof,
  isScenario,
  sampleCost,
  scenarios,
  type Check,
  type DrawProof,
  type Ending,
  type Refusal,
  type ScenarioName,
} from "./purchase-scenarios"

const never = new Promise<never>(() => {})
/** A sample saves nothing. */
const close = async () => {}
const unavailable = () => Promise.reject(new Error("Sample read failure"))
const after = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export const sample: SavedPurchase = {
  serial: 1,
  poolBefore: 88,
  buyer: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
  ticket: "9pQmZ4vYcN8sKdE2wXbT6hRfL3gJuA7yPnMoV5iC4RtZ",
  blockValue: "8xKqW2nVdR5tYbJ7mPcLs9fHgA4eUzQxN6oTi1Bk3fPz",
  slot: 531_963_436,
  at: Date.now(),
  signature: "3".repeat(88),
}

const sampleCheck = (check: Check): BlockCheck =>
  check === "mismatched"
    ? { kind: check, value: "Hb2vQ7mXeT9sNcRd4yKpLf6gWjA3uZ8oViB5n1tYxW9Lk" }
    : { kind: check }

/** The design review names its samples with one word. These are the ones that show a purchase. */
const reviews: Record<string, { check?: Check; delivers?: number; press?: true; opened?: true }> = {
  result: { check: "matched" },
  opening: { delivers: 10 },
  "opening-alt": { delivers: 62 },
  "pack-grail": { delivers: 55 },
  "pack-rare": { delivers: 15 },
  "pack-scarce": { delivers: 10 },
  "pack-common": { delivers: 35 },
  "pack-measure": { delivers: 55 },
  approval: { press: true },
  "draw-again": { delivers: 35, opened: true },
}

/** How the sample buyer can sign in, as Privy lists it. */
const signIns = {
  email: [{ type: "email" }, { type: "wallet", walletClientType: "privy" }],
  wallet: [{ type: "wallet", walletClientType: "phantom" }],
}

type Options = ReturnType<typeof params> & { price: number }

function params() {
  const query = new URLSearchParams(location.search)
  const reviewName = query.get("review")
  const review = reviews[reviewName ?? ""] ?? {}
  const condition = import.meta.env.MODE === "pr-preview" ? packCondition(reviewName) : undefined
  const proofParam = import.meta.env.MODE === "pr-preview" ? query.get("draw-proof") : null
  const drawProof = isDrawProof(proofParam) ? proofParam : undefined
  const external = query.get("wallet") === "external"
  return {
    scenario: query.get("purchase"),
    condition,
    check: (query.get("check") as Check | null) ?? review.check ?? (drawProof ? "matched" : null),
    drawProof,
    refused: query.get("refused") as Refusal | null,
    ending: (query.get("ending") ?? "delivered") as Ending,
    external,
    signIn: signIns[query.get("login") === "email" && !external ? "email" : "wallet"],
    /**
     * "late" keeps the fee off the panel until a press. "raised" costs more at the press than on the screen.
     * "loading", "unavailable" and "pending" (until a press) answer the page's own reads, so they reach every fee row.
     */
    fee: query.get("fee"),
    paid: Number(query.get("paid")) || undefined,
    /**
     * Seconds from the approval to the end, to do something else on the page in between. When the signature of a buyer
     * without an external wallet timed out, "You can draw again." waits as long, so both sentences can be read.
     */
    wait: Number(query.get("wait")) || 5,
    /** Seconds from there until the money of an `ending=refunded` is back. */
    refund: Number(query.get("refund")) || 4,
    delivers: condition && "stall" in condition ? indexedPack.serial : review.delivers,
    /** Starts at the result of the coin it delivers, with the pack already skipped. */
    opened: review.opened,
    /** Presses the button once the page is ready, to open what only a press shows. */
    press: review.press ?? query.get("press") === "1",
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

/** Skips the first pack as its own button does. The next one is the buyer's to open. */
function skipPack(signal: AbortSignal) {
  const observer = new MutationObserver(() => {
    const skip = document.querySelector<HTMLElement>(".pack-skip")
    if (!skip) return
    observer.disconnect()
    skip.click()
  })
  observer.observe(document.body, { childList: true })
  signal.addEventListener("abort", () => observer.disconnect(), { once: true })
}

/** Holds the page's reads of the fee until `answerFee`, past the time limit that would turn them into a dash. */
let answerFee = () => {}
function holdFee() {
  const { fetch } = globalThis
  const { promise, resolve } = Promise.withResolvers<void>()
  answerFee = resolve
  const held = async (...[input, init]: Parameters<typeof fetch>) => {
    const { body } = init ?? {}
    if (typeof body !== "string" || !body.includes("getMinimumBalanceForRentExemption"))
      return fetch(input, init)
    await promise
    return fetch(input, { ...init, signal: null })
  }
  globalThis.fetch = Object.assign(held, fetch)
}

type Chain = { pool: Pool; intake: Intake; cost: number | null }

/** Reads and one purchase against a sample chain. Only an approved sample purchase or a test moves it. */
function sampleServices(
  start: Partial<PurchaseState>,
  chain: Chain,
  {
    refused,
    ending,
    external,
    signIn,
    fee,
    price,
    paid = price,
    delivers,
    wait,
    refund,
    condition,
  }: Options,
  {
    action,
    buyer,
    signal,
    pack,
  }: { action: HTMLElement; buyer: string; signal: AbortSignal; pack?: SavedPurchase },
): PurchaseServices<SavedPurchase> {
  const embeddedSession = () => onlyEmbeddedWallets(signIn)
  const poolAt =
    start.after?.kind === "signatureTimeout" && embeddedSession()
      ? performance.now() + wait * 1_000
      : 0
  let approvedAt: number | undefined
  let returningReads = 0
  const resultAt = performance.now() + (condition && "wait" in condition ? condition.wait : 0)
  // The first press reads the late fee. From then on every read answers, as after a slow start.
  let feeRead = fee !== "late"
  let signatures = 0
  let refusals = 0
  const answer = <T extends string>(value: T) =>
    value === "unreadable" ? unavailable() : Promise.resolve(value as Exclude<T, "unreadable">)
  const count = () => {
    action.dataset.signatures = String(signatures)
  }
  count()
  return {
    async readPool() {
      if (start.checking) return never
      const held = poolAt - performance.now()
      if (held > 0) await after(held)
      return answer(chain.pool)
    },
    readIntake: () => answer(chain.intake),
    async readCost() {
      const pressed = action.dataset.purchaseStep === "preparing"
      feeRead ||= pressed
      if (!feeRead) return never
      await after(300)
      if (chain.cost === null) return unavailable()
      return chain.cost + (fee === "raised" && pressed ? 500_000 : 0)
    },
    async canPay(cost) {
      const balance = await readBalance(buyer, false)
      if (balance === null) throw new Error("The sample wallet changed")
      return drawFunding(balance, price, { ...(await networkCost()), cost })
    },
    embeddedSession,
    async buy({ deadline, canStart, walletOpens, signed, submitted, hideWalletUI }) {
      await after(600)
      try {
        if (
          !(await beforeSigning(deadline - performance.now(), signal, async ({ signal }) =>
            canStart({ signal }),
          ))
        )
          return "abandoned"
      } catch {
        return "unprepared"
      }
      if (ending === "unprepared") return "unprepared"
      walletOpens()
      signatures++
      count()
      // The page decides by the amounts on screen and src/privy.ts by the sign-in, here as in the real purchase.
      const confirms = !hideWalletUI() || !embeddedSession()
      if (confirms && !(await approve(paid, signal)))
        return external ? "walletDidNotSign" : "cancelled"
      if (ending === "wallet-error") return external ? "walletDidNotSign" : "unprepared"
      const signedAt = performance.now()
      action.dataset.purchase = `sample-${signatures}`
      const signature = String(signatures + 1).repeat(88)
      signed(signature, sample.ticket)
      const sending = after(Number(new URLSearchParams(location.search).get("sendMs") ?? 1_200))
      submitted({
        ticket: sample.ticket,
        signature,
        signedAt,
        accepted: sending.then(() => !refused),
      })
      await sending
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
        if (condition && !("stall" in condition)) {
          const read = returningReads++
          action.dataset.reviewRefundReads = String(read + 1)
          if (read < 4)
            return read % 2
              ? { stage: "drawing", paid }
              : { stage: "resultUnavailable", unread: true }
          return { stage: "refunding", paid }
        }
        if (delivers && !resultHeld && performance.now() >= resultAt)
          return {
            delivered: pack ?? { ...sample, serial: delivers, buyer },
            close,
            seen: async () => {
              if (unopened === pack) unopened = undefined
              return true
            },
          }
        if (start.checking) return never
        if (start.own?.unread) return unavailable()
        // The purchase of a held review pack is not part of `start`. It is still being drawn.
        return { stage: start.own?.stage ?? "drawing" }
      }
      const elapsed = Date.now() - approvedAt
      if (elapsed < 2_000) return { stage: "sent" }
      if (ending === "unknown") return unavailable()
      if (elapsed < wait * 1_000) return { stage: "drawing", paid }
      if (ending === "delivered") {
        action.dataset.reviewDelivered = ""
        return {
          delivered: { ...sample, buyer },
          close,
          async seen() {
            action.dataset.reviewSeen = ""
            return true
          },
        }
      }
      if (ending === "expired") return { notReceived: true, close }
      if (elapsed < (wait + refund) * 1_000) return { stage: "refunding", paid }
      return { refunded: { paid, signature: "4".repeat(88) }, close }
    },
  }
}

/** The state a scenario starts in, with the paid amount of the URL. */
function startOf(name: ScenarioName, { paid, price }: Options) {
  const { state }: { state: Partial<PurchaseState> } = scenarios[name]
  const amount = paid ?? price
  return {
    ...state,
    cost: "cost" in state ? state.cost : sampleCost(),
    ...(state.own && { own: { ...state.own, paid: amount } }),
    ...(state.after?.kind === "refunded" && { after: { ...state.after, paid: amount } }),
  } satisfies Partial<PurchaseState>
}

/**
 * `result=held` opens a review pack before its result, which then waits for a "purchase-preview" event. Until then the
 * page reads that the coin is being drawn, or with `purchase=result-unknown` cannot read it.
 */
let resultHeld = new URLSearchParams(location.search).get("result") === "held"
let scenario: ScenarioName | undefined
let chain: Chain
let moves: Partial<Chain> = {}
let replace = () => {}
let answer: BlockCheck | undefined
let card: ReturnType<typeof purchaseResultCard> | undefined
let sheet: Sheet | undefined
type DrawProofAnswer = Exclude<DrawProof, "checking">
let answerDrawProof: ((status: DrawProofAnswer) => void) | undefined
// The tests walk through every state and answer, and move the sample chain, without loading the page again.
document.addEventListener("purchase-preview", (event) => {
  const { detail } = event as CustomEvent<{
    scenario?: ScenarioName
    check?: Check
    drawProof?: DrawProofAnswer
    move?: Partial<Chain>
    deliver?: true
  }>
  // With a new state, the move belongs to the chain that state is about to start.
  if (detail.scenario) moves = detail.move ?? {}
  else if (detail.move) Object.assign(chain, detail.move)
  if (detail.check) card?.showCheck((answer = sampleCheck(detail.check)))
  if (detail.drawProof) answerDrawProof?.(detail.drawProof)
  if (detail.deliver) resultHeld = false
  if (!detail.scenario) return
  scenario = detail.scenario
  // Another sample is another visit.
  clearPurchaseToast()
  replace()
})

function showResult(check: Check, buyer: string, signal: AbortSignal, drawProof?: DrawProof) {
  answer = sampleCheck(check)
  const fixture = drawProof && Promise.withResolvers<DrawProofAnswer>()
  if (fixture) {
    if (drawProof === "checking") answerDrawProof = fixture.resolve
    else if (drawProof) fixture.resolve(drawProof)
  }
  card = purchaseResultCard(
    { ...sample, buyer },
    answer,
    () => {
      sheet?.close()
      document.querySelector<HTMLElement>("#m-action button")?.click()
    },
    signal,
    fixture ? () => fixture.promise : undefined,
  )
  sheet = openResultSheet(card, { fullHeight: true, opener: null })
  if (fixture) sheet.dialog.querySelector<HTMLDetailsElement>("details.proof")!.open = true
  signal.addEventListener(
    "abort",
    () => {
      answerDrawProof = undefined
      sheet?.dispose()
    },
    { once: true },
  )
}

/**
 * `pack=unopened` starts Profile with a pack to open. It lasts until Gacha shows the coin or the page is loaded again:
 * a sample saves nothing, so another tab never hears of it.
 */
const initialQuery = new URLSearchParams(location.search)
const indexFirst =
  import.meta.env.MODE === "pr-preview" && initialQuery.get("review") === "pack-index-first"
let unopened = indexFirst
  ? { ...sample, ...indexedPack, buyer: fixtureWallet }
  : initialQuery.get("pack") === "unopened"
    ? {
        ...sample,
        buyer: initialQuery.get("coins") === "none" ? firstTimeWallet : fixtureWallet,
        serial: 62,
        ticket: "6".repeat(44),
        signature: "2".repeat(88),
      }
    : undefined
let opened = false
export async function purchaseSource({
  wallet,
  price,
  signal,
}: PurchaseSourceOptions): Promise<PurchaseSource> {
  const options = { ...params(), price }
  const pack = unopened?.buyer === wallet ? unopened : undefined
  // The sample coin belongs to the first wallet. The one after a switch has bought nothing.
  if (pack) options.delivers = pack.serial
  else if (opened) options.delivers = undefined
  const buyer = wallet ?? sample.buyer
  const state = startOf(
    scenario ?? (isScenario(options.scenario) ? options.scenario : "ready"),
    options,
  )
  if (options.condition && !("stall" in options.condition))
    state.own = { stage: "refunding", paid: price, ticket: sample.ticket }
  chain = {
    pool: state.pool ?? "open",
    intake: state.intake ?? "open",
    cost: state.cost === undefined ? sampleCost() : state.cost,
    ...moves,
  }
  moves = {}
  if (wallet && !opened) {
    opened = true
    if (options.fee === "pending") holdFee()
    if (options.opened) skipPack(signal)
    if (options.check && !options.scenario)
      showResult(options.check, buyer, signal, options.drawProof)
    // After the page has started the purchase this source belongs to.
    if (options.press)
      setTimeout(() => document.querySelector<HTMLElement>("#m-action button")?.click())
  }
  const replaced = Promise.withResolvers<void>()
  replace = replaced.resolve
  const { fee } = options
  if (fee === "late") state.cost = undefined
  const fixtureCost = fee === "loading" || fee === "unavailable" || fee === "pending"
  const action = document.getElementById("m-action")!
  const services = sampleServices(state, chain, options, {
    action,
    buyer,
    signal,
    pack,
  })
  if (state.after?.kind === "signatureTimeout")
    state.after = { ...state.after, embedded: services.embeddedSession() }
  if (fixtureCost) {
    state.cost = fee === "unavailable" ? null : undefined
    services.readCost = async () => {
      if (action.dataset.purchaseStep === "preparing") answerFee()
      return (await networkCost()).cost
    }
  }
  return {
    start: options.delivers
      ? {
          ...state,
          own: {
            stage: "drawing",
            paid: price,
            signature: pack?.signature ?? "2".repeat(88),
            ...((pack || resultHeld || options.condition) && {
              ticket: pack?.ticket ?? sample.ticket,
            }),
          },
        }
      : state,
    services,
    async checkBlock() {
      await after(4_000)
      const check = sampleCheck(options.check ?? "matched")
      return check.kind === "checking" ? null : check
    },
    indexDelivery: async (readLists) => readLists(),
    replaced: replaced.promise,
  }
}

export const savedPurchasesReady = async () => {}

/** One finished sample purchase, one paid back with `ending=refunded`, and one still to open with `pack=unopened`. */
export function savedPurchases(wallet: string): PurchaseRecord {
  const { check, ending, paid = drawPrice()! } = params()
  const history = new URLSearchParams(location.search).get("review") === "history"
  const refunds =
    ending === "refunded"
      ? [{ ticket: "5".repeat(44), paid, at: Date.now() - 3_600_000, signature: "4".repeat(88) }]
      : []
  const open =
    unopened?.buyer === wallet
      ? {
          requestId: "0".repeat(32),
          ticket: unopened.ticket,
          paid,
          signature: indexFirst ? indexedPack.request : unopened.signature,
          lastValidBlockHeight: 1,
        }
      : undefined
  if (!check && !history) return { open, results: [], refunds }
  const answer = sampleCheck(check ?? "matched")
  const result = {
    ...sample,
    buyer: wallet,
    ...(history && { serial: 10 }),
    ...(answer.kind !== "checking" && { check: answer }),
  }
  return { open, results: [result], refunds }
}
