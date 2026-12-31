import type { WalletConnection } from "../wallet-access"
import { within } from "./deadline"
import { mayHideDrawWalletUI, type ShownDrawAmounts } from "./draw-wallet-ui"
import { NetworkCostRateLimit } from "./network-cost"
import { beforeSigning, RpcRateLimit, type PurchaseRpcRead } from "./purchase-rpc"
import {
  initialPurchase,
  type Aftermath,
  type Intake,
  type OwnPurchase,
  type Pool,
  type PurchaseState,
} from "./purchase-view"

/** How a purchase ended. */
export type PurchaseEnd<Result> =
  | {
      delivered: Result
      /** The next draw may clear only the open record if a shown result still cannot be saved. */
      seen?: (discardOnFailure?: boolean) => Promise<boolean>
      /** A different tab may have already shown the result and cleared this record. */
      canReopen?: () => boolean
    }
  | { refunded: { paid: number; signature?: string } }
  /** The chain confirms the contract refused it, which `buy` could not tell. */
  | { refused: true }
  /** The signed purchase expired and the chain confirms it never arrived. */
  | { notReceived: true }

/** One answer about the buyer's purchase. */
export type PurchaseRead<Result> =
  /** `paid` is what the purchase itself records. It replaces the page's price, which can differ by then. */
  | { stage: string; paid?: number; signature?: string; ticket?: string; unread?: boolean }
  | { notReceived: true; close: (here: () => boolean) => Promise<void | false> }
  | (Exclude<PurchaseEnd<Result>, { notReceived: true }> & {
      /**
       * Saves this end when the page is ready to tell the buyer. A delivered purchase stays open until
       * the result is actually shown and seen is called. It resolves even when the end could not be saved.
       * Every other end stays open too if `here` is false once it can be saved, so the next visit tells it.
       */
      close: (here: () => boolean) => Promise<void>
    })

export type BuyOutcome =
  | "sent"
  | "cancelled"
  | "signatureTimeout"
  /** Also when Retry in Privy's confirmation signed with another blockhash, which is never sent. */
  | "signatureExpired"
  | "walletDidNotSign"
  /** The press no longer belongs to this page or buyer, or expired before the quote was prepared. */
  | "abandoned"
  | "walletUnavailable"
  /** The contract refused it, and that is certain. */
  | "refused"
  /** A chain read was still rate-limited when preparation stopped. */
  | "limited"
  /** There was no valid quote or no usable signature, so nothing was sent. */
  | "unprepared"
  | "paused"
  | "reload"

export type PurchaseSubmission = {
  ticket: string
  signature: string
  signedAt: number
  accepted: Promise<boolean>
}

/** The balance and the rounded requirement from the same purchase check, in lamports. */
export type DrawShortfall = { balance: number; required: number }

export interface PurchaseServices<Result> {
  readPool(scope?: PurchaseRpcRead): Promise<Exclude<Pool, "unreadable">>
  readIntake(): Promise<Exclude<Intake, "unreadable">>
  /** Lamports besides the price, at the chain's current rates. `reuse` accepts what a screen read a moment ago. */
  readCost(reuse?: boolean): Promise<number>
  /** Without a wallet, background fee reads only supply an estimate for display. */
  displayOnlyCost?: boolean
  /** Whether the wallet can pay the price and this cost and keep what the network requires. */
  canPay(cost: number): Promise<boolean | DrawShortfall | null>
  /** Whether the buyer of this purchase is still the one signed in, without an external wallet. */
  embeddedSession(): boolean
  /** Waits for a connection if the signing wallet is absent. An existing connection needs no prompt. */
  connectWallet?(walletOpens: () => void): Promise<WalletConnection> | undefined
  /**
   * Gets a fresh quote and asks the wallet for one signature. `walletOpens` runs right before the wallet is asked,
   * `signed` before the purchase is sent or followed, `submitted` once a new send has started.
   * A rejection means nobody can tell whether it was sent.
   */
  buy(progress: {
    deadline: number
    walletOpens: () => void
    signed: (signature: string, ticket?: string) => void
    submitted: (submission: PurchaseSubmission) => void
    /** The signal ends any wait for a page. Quote receipt and opening the wallet are immediate checks. */
    canStart: (wait: {
      signal: AbortSignal
      when?: "quoteReceived" | "beforeWallet" | "openingWallet"
    }) => boolean | Promise<boolean>
    hideWalletUI: () => boolean
  }): Promise<BuyOutcome>
  /**
   * Reads the purchase that `buy` started. It may remember finality even if a result arrives too late to show.
   */
  readPurchase(timeout?: AbortSignal): Promise<PurchaseRead<Result>>
}

type Conditions = Pick<PurchaseState, "pool" | "intake" | "cost">
type DrawGuard = (quoted?: true) => "expired" | "differentAccount" | null
const canDraw = ({ pool, intake, cost }: Conditions) =>
  pool === "open" && intake === "open" && cost !== null
const afterReading = (after: Aftermath | null, read: Conditions) =>
  after?.kind === "signatureTimeout" ? { ...after, canRetry: canDraw(read) } : after

const POOL_MS = 5_000
const PURCHASE_MS = 2_500
const SLOWEST_MS = 60_000
const BALANCE_RETRY_MS = 700
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
/** The longest wait for one read before the wallet opens. Then it counts as failed. */
export const READ_MS = 8_000
/** The time for the quote and its chain reads after the buyer can draw. */
export const PREPARE_MS = 15_000
/**
 * The longest wait for one read of a sent purchase. With its accounts still open, a refund that was paid out takes the
 * most requests: five, one after another (accounts, purchase, history, payout, refund), at 3 seconds each. Restoring a
 * closed one from its published copy takes more, with up to PAYOUT_READ_MS for the link alone. If that runs over, the
 * read starts over, and from the third time on it has SLOW_PURCHASE_READ_MS.
 */
export const PURCHASE_READ_MS = 15_000
/**
 * The same once the page says it cannot confirm the result. Every read starts over, so on a line too slow for the
 * first wait a longer one is what lets the result arrive. The buyer already has the link to the transaction.
 */
export const SLOW_PURCHASE_READ_MS = 45_000

// A replacement watch on this page shares the load from reads its predecessor stopped waiting for.
let timedOutPurchaseReads = 0

const noPurchaseFailures = { count: 0, resultUnavailable: false }

function countPurchaseRead(
  previous: typeof noPurchaseFailures,
  unread: boolean | undefined,
  resultUnavailable: boolean,
) {
  const count = previous.resultUnavailable === resultUnavailable ? previous.count : 0
  return { count: unread ? count + 1 : 0, resultUnavailable }
}

/**
 * Runs one purchase at a time. The wallet opens only from `draw`, after a read that says the buyer can draw and what
 * it costs. Every other path only reads.
 */
export function purchaseFlow<Result>({
  services,
  price,
  start = {},
  onChange,
  onDelivered,
  onSubmitted,
  onShort,
  onConnectionFailure,
  signal,
  hidden = () => false,
  sleep = wait,
}: {
  services: PurchaseServices<Result>
  price: number
  /** What the page already knows: a purchase it saved, or a pool it knows is sold out. */
  start?: Partial<PurchaseState>
  onChange: (state: PurchaseState) => void
  onDelivered: (result: Result, seen: () => void) => void
  onSubmitted?: (submission: PurchaseSubmission) => void
  /** The buyer pressed without enough SOL. The wallet did not open. */
  onShort: (shortfall?: DrawShortfall) => void
  onConnectionFailure?: (result: "unavailable" | "mismatch") => void
  signal: AbortSignal
  /** Whether nobody can see the page. It then stops asking whether the buyer can draw, until `resume`. */
  hidden?: () => boolean
  sleep?: (ms: number) => Promise<void>
}) {
  let state: PurchaseState = { ...initialPurchase, ...start }
  let refusals = 0
  // A press makes the answers of reads that began before it stale.
  let turn = 0
  let failures = { pool: 0, intake: 0, cost: 0 }
  let purchaseFailures = noPurchaseFailures
  // A shorter pause after an old drawing must not cut short the next refund read.
  let refundReadFailures = noPurchaseFailures
  // `buy` reports how the purchase started; until it does, reading the same purchase could contradict it.
  let buying = false
  let firstWatch = true
  let unseenDelivery:
    | {
        result: Result
        seen: () => void
        shown: boolean
        retry: () => Promise<boolean>
        canReopen?: () => boolean
      }
    | undefined
  let wake = () => {}
  let watchAfter = 0
  let displayCostRetryAt = 0

  function set(change: Partial<PurchaseState>) {
    if (signal.aborted) return
    state = { ...state, ...change }
    onChange(state)
  }

  const readOnce = <T>(run: () => Promise<T>) => within(READ_MS, run())

  async function readConditions({
    retry,
    reuseCost = false,
    displayCost = false,
  }: {
    retry?: <T>(run: (scope: PurchaseRpcRead) => Promise<T>) => Promise<T>
    reuseCost?: boolean
    displayCost?: boolean
  } = {}): Promise<Conditions> {
    const readCost = () => services.readCost(reuseCost || displayCost)
    const [pool, intake, cost] = await Promise.all([
      (retry
        ? retry((scope) => services.readPool(scope))
        : readOnce(() => services.readPool())
      ).catch(() => "unreadable" as const),
      readOnce(() => services.readIntake()).catch(() => "unreadable" as const),
      (displayCost && Date.now() < displayCostRetryAt
        ? Promise.resolve(null)
        : retry
          ? retry(({ read }) => read(readCost))
          : readOnce(readCost)
      ).catch((error: unknown) => {
        if (displayCost && error instanceof NetworkCostRateLimit) displayCostRetryAt = error.retryAt
        return null
      }),
    ])
    return { pool, intake, cost }
  }

  /** The buyer is waiting for this answer, so one failure is enough to say so. */
  function answer(read: Conditions, change: Partial<PurchaseState> = {}) {
    failures = {
      pool: Number(read.pool === "unreadable"),
      intake: Number(read.intake === "unreadable"),
      cost: Number(read.cost === null),
    }
    set({ ...read, own: null, checking: false, held: false, ...change })
    wake()
  }

  function rateLimited(read: Conditions, change?: Partial<PurchaseState>) {
    // Leave time for the rate limit to clear before resuming the ordinary watch.
    watchAfter = performance.now() + POOL_MS
    return answer(read, change)
  }

  const here = () => !signal.aborted
  async function refused(reason: "send" | "chain", close?: (here: () => boolean) => Promise<void>) {
    refusals++
    const after = { kind: "refused", reason } as const
    set({ own: null, checking: true, after })
    const next = await readConditions()
    if (signal.aborted) return
    await close?.(here)
    answer(next, { after, held: canDraw(next) && refusals > 1 })
  }

  const afterExpiredPress = (after: Aftermath | null): Aftermath => {
    if (
      after?.kind === "refused" ||
      after?.kind === "signatureTimeout" ||
      after?.kind === "refunded"
    )
      return after
    return { kind: "expiredPress" }
  }
  const noteExpiredPress = () => {
    if (state.own) return
    const after = afterExpiredPress(state.after)
    if (after !== state.after) set({ after })
  }

  /** Null when the balance stays unknown after one more read, whatever the first one lacked. */
  async function readFunding(cost: number) {
    let reads = 0
    const canPay = () => {
      reads++
      return services.canPay(cost)
    }
    try {
      return await beforeSigning(READ_MS, signal, async ({ read, check }) => {
        // After HTTP 429 `read` itself waits and reads again. That is the one more read.
        const funded = await read(canPay).catch((error: unknown) => {
          if (reads > 1 || error instanceof RpcRateLimit) throw error
          return null
        })
        if (funded !== null || reads > 1) return funded
        await wait(BALANCE_RETRY_MS)
        check()
        return canPay()
      })
    } catch {
      return null
    }
  }

  const cannotStart = () =>
    !!state.own || state.checking || state.quoteIssue === "reload" || signal.aborted

  let lastDrawAmounts: ShownDrawAmounts | undefined
  function noteDrawAmounts(shown: ShownDrawAmounts | undefined) {
    if (state.own?.stage === "preparing") lastDrawAmounts = shown
  }

  async function draw(guard: DrawGuard = () => null, shown?: ShownDrawAmounts) {
    if (cannotStart()) return
    const first = guard()
    if (first) {
      if (first === "expired") noteExpiredPress()
      return
    }
    if (unseenDelivery) {
      if (unseenDelivery.shown) {
        if (!(await unseenDelivery.retry())) return
        // Another press may have started a purchase during that save.
        if (cannotStart()) return
      } else if (unseenDelivery.canReopen?.() !== false) {
        return onDelivered(unseenDelivery.result, unseenDelivery.seen)
      }
      unseenDelivery = undefined
    }
    if (state.held && state.after?.kind === "refused") return check()
    const previousAfter = state.after
    let deadline = performance.now() + 2 * READ_MS + PREPARE_MS
    lastDrawAmounts = shown
    turn++
    set({
      own: { stage: "preparing", paid: price },
      after: null,
      held: false,
      quoteIssue: undefined,
    })
    let limited = false
    const readRpc = <T>(run: (scope: PurchaseRpcRead) => Promise<T>) =>
      beforeSigning(READ_MS, signal, run).catch((error: unknown) => {
        limited ||= error instanceof RpcRateLimit
        throw error
      })
    const read = await readConditions({ retry: readRpc })
    if (signal.aborted) return
    const finish = limited ? rateLimited : answer
    const abandon = (reason: ReturnType<DrawGuard>) =>
      finish(read, { after: reason === "expired" ? afterExpiredPress(previousAfter) : null })
    const beforeFunding = guard()
    if (beforeFunding) return abandon(beforeFunding)
    if (!canDraw(read))
      return finish(read, { after: read.pool === "busy" ? { kind: "busy" } : null })
    // A closed pool needs no balance read. An open pool still needs a known balance.
    const funded = await readFunding(read.cost!)
    if (signal.aborted) return
    const afterFunding = guard()
    if (afterFunding) return abandon(afterFunding)
    if (funded === null) return answer(read, { after: { kind: "unprepared" } })
    if (funded !== true) {
      answer(read)
      return onShort(funded || undefined)
    }
    // The page shows the cost of this purchase before the wallet asks for it.
    set(read)
    const walletOpens = () => set({ own: { stage: "wallet", paid: price } })
    const connectingAt = performance.now()
    const connection = services.connectWallet?.(walletOpens)
    if (connection) {
      const result = await connection
      if (signal.aborted) return
      const afterConnection = guard()
      if (afterConnection) return abandon(afterConnection)
      if (result === "cancelled") return answer(read, { after: { kind: "walletCancelled" } })
      if (result !== "connected") {
        answer(read)
        return onConnectionFailure?.(result)
      }
      // Wallet approval is the buyer's time, outside the preparation budget.
      deadline += performance.now() - connectingAt
    }
    let outcome: BuyOutcome | "unknown"
    let signature: string | undefined
    let ticket: string | undefined
    buying = true
    try {
      outcome = await services.buy({
        deadline,
        canStart: ({ when }) =>
          guard(when === "beforeWallet" || when === "openingWallet" ? true : undefined) === null,
        hideWalletUI: () =>
          mayHideDrawWalletUI(shown, price, read.cost!) &&
          mayHideDrawWalletUI(lastDrawAmounts, price, read.cost!),
        walletOpens,
        signed(value, id) {
          signature = value
          ticket = id
          set({ own: { stage: "sent", paid: price, signature, ticket } })
        },
        submitted(submission) {
          if (!signal.aborted) onSubmitted?.(submission)
        },
      })
    } catch {
      outcome = "unknown"
    }
    if (outcome === "refused") await refused("send")
    buying = false
    if (signal.aborted || outcome === "refused") return
    if (outcome === "abandoned") return abandon(guard())
    if (outcome === "cancelled" || outcome === "walletDidNotSign")
      return answer(read, { after: { kind: outcome } })
    if (outcome === "signatureTimeout" || outcome === "signatureExpired")
      return answer(read, {
        after: {
          kind: "signatureTimeout",
          expired: outcome === "signatureExpired",
          embedded: services.embeddedSession(),
        },
      })
    if (outcome === "paused" || outcome === "reload") return answer(read, { quoteIssue: outcome })
    if (outcome === "limited") return rateLimited({ ...read, pool: "unreadable" })
    if (outcome === "walletUnavailable") {
      answer(read)
      return onConnectionFailure?.("unavailable")
    }
    if (outcome === "unprepared") {
      // Luster may have stopped taking purchases since the first read. When everything reads as open, the hold
      // keeps the message until the buyer's next press.
      const next = await readConditions()
      return answer(next, {
        after: next.pool === "busy" ? { kind: "busy" } : null,
        held: canDraw(next),
      })
    }
    purchaseFailures = refundReadFailures = noPurchaseFailures
    set({ own: { stage: "sent", paid: price, signature, ticket, unread: outcome === "unknown" } })
    wake()
  }

  /** Reads again. It never opens the wallet, whatever the answer. */
  async function check() {
    if (state.checking || state.quoteIssue === "reload" || signal.aborted) return
    if (state.own) {
      if (!state.own.unread) return
      set({ checking: true })
      return wake()
    }
    turn++
    set({ checking: true, quoteIssue: undefined })
    const kind = state.after?.kind
    const after =
      kind === "refused" || kind === "refunded" || kind === "signatureTimeout" ? state.after : null
    const read = await readConditions()
    answer(read, { after: afterReading(after, read) })
  }

  async function watchConditions() {
    const at = turn
    // A buyer uses the recent estimate only on arrival. A visitor can reuse it until it expires.
    const reuseCost = firstWatch && turn === 0
    firstWatch = false
    const read = await readConditions({ reuseCost, displayCost: services.displayOnlyCost })
    if (signal.aborted || at !== turn) return
    failures.pool = read.pool === "unreadable" ? failures.pool + 1 : 0
    failures.intake = read.intake === "unreadable" ? failures.intake + 1 : 0
    // The fee has its own wait after a 429, so intake and pool checks can keep their usual pace.
    failures.cost = read.cost === null && Date.now() >= displayCostRetryAt ? failures.cost + 1 : 0
    // One failed read keeps what the page says. A refund keeps the cost of the purchase it belongs to.
    set({
      after: afterReading(state.after, read),
      pool: failures.pool === 1 ? state.pool : read.pool,
      intake: failures.intake === 1 ? state.intake : read.intake,
      cost:
        failures.cost === 1
          ? state.cost
          : state.after?.kind === "refunded"
            ? (state.cost ?? read.cost)
            : read.cost,
    })
  }

  async function watchPurchase(own: OwnPurchase) {
    const returning = own.stage === "refunding"
    let read: PurchaseRead<Result>
    let pending = false
    let timedOut = false
    const timeout = new AbortController()
    try {
      const reading = services.readPurchase(timeout.signal)
      pending = true
      const finished = () => {
        pending = false
        if (timedOut) timedOutPurchaseReads--
      }
      void reading.then(finished, finished)
      read = await within(
        own.unread || (returning && refundReadFailures.count > 1)
          ? SLOW_PURCHASE_READ_MS
          : PURCHASE_READ_MS,
        reading,
      )
    } catch (error) {
      if (pending) {
        timedOut = true
        timedOutPurchaseReads++
        timeout.abort(error)
      }
      purchaseFailures = countPurchaseRead(purchaseFailures, true, false)
      refundReadFailures = countPurchaseRead(refundReadFailures, true, false)
      if (returning) return set({ checking: false })
      const unread = own.unread || purchaseFailures.count > 1
      return set({ own: { ...own, unread }, checking: false })
    }
    if (signal.aborted) return
    if ("stage" in read) {
      const {
        stage,
        paid = own.paid,
        signature = own.signature,
        ticket = own.ticket,
        unread,
      } = read
      if (read.ticket && (ticket !== own.ticket || signature !== own.signature)) {
        purchaseFailures = refundReadFailures = noPurchaseFailures
        return set({ own: { stage, paid, signature, ticket, unread }, checking: false })
      }
      // A finalized pending ticket can only be drawing before its deadline. If we
      // have already seen it expire, that snapshot cannot take the purchase back.
      if (returning && stage === "drawing") {
        if (!unread) purchaseFailures = noPurchaseFailures
        return set({ checking: false })
      }
      const resultUnavailable = stage === "resultUnavailable"
      purchaseFailures = countPurchaseRead(purchaseFailures, unread, resultUnavailable)
      refundReadFailures = countPurchaseRead(refundReadFailures, unread, resultUnavailable)
      if (returning && stage !== "refunding") return set({ checking: false })
      if (resultUnavailable && purchaseFailures.count === 1) return set({ checking: false })
      if (stage === "sent" && !unread && ["drawing", "resultUnavailable"].includes(own.stage))
        return set({ own: { ...own, unread: own.stage === "resultUnavailable" }, checking: false })
      return set({ own: { stage, paid, signature, ticket, unread }, checking: false })
    }
    if (returning && !("delivered" in read || "refunded" in read)) return set({ checking: false })
    turn++
    // It never reached the contract, so it neither counts as a refusal nor ends a run of them.
    if ("notReceived" in read) {
      const next = await readConditions()
      if (signal.aborted) return
      const closed = await read.close(here)
      if (signal.aborted) return
      if (closed === false) {
        purchaseFailures = countPurchaseRead(purchaseFailures, true, false)
        return set({ own: { ...own, unread: true }, checking: false })
      }
      purchaseFailures = refundReadFailures = noPurchaseFailures
      return answer(next, { after: { kind: "refused", reason: "expired" } })
    }
    purchaseFailures = refundReadFailures = noPurchaseFailures
    if ("refused" in read) return refused("chain", read.close)
    refusals = 0
    const after =
      "refunded" in read
        ? {
            kind: "refunded" as const,
            paid: read.refunded.paid,
            signature: read.refunded.signature,
          }
        : null
    await read.close(here)
    if (signal.aborted) return
    if ("delivered" in read && read.seen) {
      const seen = read.seen
      const delivery = {
        result: read.delivered,
        shown: false,
        retry: () => seen(true),
        canReopen: read.canReopen,
        async seen() {
          if (signal.aborted || unseenDelivery !== delivery) return
          delivery.shown = true
          if ((await seen()) && unseenDelivery === delivery) unseenDelivery = undefined
        },
      }
      unseenDelivery = delivery
    }
    set({ own: null, checking: false, after })
    if ("delivered" in read) onDelivered(read.delivered, unseenDelivery?.seen ?? (() => {}))
  }

  async function watch() {
    while (!signal.aborted) {
      const { own, checking, held } = state
      const woken = new Promise<void>((resolve) => (wake = resolve))
      if (own) {
        if (!buying && own.stage !== "preparing" && own.stage !== "wallet") await watchPurchase(own)
      } else if (!checking && !held && !hidden()) {
        const delay = watchAfter - performance.now()
        if (delay > 0) {
          await Promise.race([sleep(delay), woken])
          continue
        }
        await watchConditions()
      }
      // Keep the original backoff while this page has several timed-out reads still running.
      const purchaseBackoff =
        own?.stage === "refunding" && timedOutPurchaseReads >= 2
          ? refundReadFailures
          : purchaseFailures
      const failed = own ? purchaseBackoff.count : Math.max(...Object.values(failures))
      const pace = (own ? PURCHASE_MS : POOL_MS) * 2 ** Math.max(0, failed - 1)
      await Promise.race([sleep(Math.min(pace, SLOWEST_MS)), woken])
    }
  }

  signal.addEventListener("abort", () => wake(), { once: true })
  onChange(state)
  void watch()
  return {
    draw,
    check,
    noteExpiredPress,
    noteDrawAmounts,
    /** The page is visible again: reads at once instead of after the current wait. */
    resume: () => wake(),
  }
}
