import { ensureIntent, fromHex, type Intent } from "../nft"

export type PurchaseScope = {
  genesis: string
  program: string
  deployment: string
  pool: string
  buyer: string
}
export type PurchaseTarget = Readonly<PurchaseScope & { nonce: string; ticket: string }>
type Payment = Readonly<{ currency: string; amount: string }>
type Submission = Readonly<{
  signature: string
  lastValidBlockHeight: number
  payment: Payment
}>
type PurchaseIntent = Intent & { submission?: Submission }
type Admission = Omit<PurchaseTarget, "genesis"> & Payment & { signature: string }
type VerifiedTicket = { admission: Admission } & (
  | { status: "admitted" | "refundable" }
  | { status: "delivered"; settlement: Pick<EcvrfDelivery, "signature" | "asset" | "position"> }
  | { status: "refundPendingClaim" }
  | { status: "refunded"; claimSignature: string }
)
type ReadResult = { status: "absent" } | { status: "pending" } | VerifiedTicket
export type PurchaseReader = (
  target: PurchaseTarget,
  submission?: Submission,
) => Promise<ReadResult>

export function assertPurchaseAdmission(
  target: PurchaseTarget,
  submission: Submission | undefined,
  admission: Admission | undefined,
) {
  if (
    !submission ||
    !admission ||
    admission.program !== target.program ||
    admission.deployment !== target.deployment ||
    admission.pool !== target.pool ||
    admission.buyer !== target.buyer ||
    admission.nonce !== target.nonce ||
    admission.ticket !== target.ticket ||
    admission.signature !== submission.signature ||
    admission.currency !== submission.payment.currency ||
    admission.amount !== submission.payment.amount
  )
    throw new Error("Admission does not match this purchase")
}

export type EcvrfAdmission = Admission & { acceptedSlot: string; deadlineSlot: string }
type EcvrfCandidate = { asset: string; prize: string; tier: number; position: number }
export type EcvrfDelivery = EcvrfCandidate & { signature: string; slot: number }
type IndexedPayment = { mint: string; amount: string }

// Projection of contracts #22's Snapshot<Draw>. Generic parameters retain the full SDK witnesses.
export type EcvrfSnapshot<A extends EcvrfAdmission, D extends EcvrfDelivery> = {
  finalized: { slot: number } | null
  data: {
    provider?: "ecvrf" | "orao" | "magicblock"
    replayRule?: "ecvrf-1" | "orao-1" | "magicblock-1"
    id: string
    pool: string
    buyer: string
    requestId: string
    requestSlot: number
    updatedSlot: number
    status: "pending" | "fulfilled" | "settled" | "refunded" | "boughtBack"
    payment: IndexedPayment
    asset: string | null
    ecvrf?: { admission: A; candidates: readonly EcvrfCandidate[]; settlement: D | null }
    claim?: {
      recipient: string
      payment: IndexedPayment
      refunded: boolean
      signature?: string
      slot?: number
    }
  }
}

export type EcvrfVerifier<A extends EcvrfAdmission, D extends EcvrfDelivery> = {
  readEcvrfAdmissionState: (
    admission: A,
  ) => Promise<{ ticket: { state: object; claimed: boolean } }>
  verifyEcvrfFinalizedDelivery: (
    admission: A,
    settlement: D,
    candidates: readonly EcvrfCandidate[],
  ) => Promise<EcvrfCandidate>
}

const isSlot = (slot: number) => Number.isSafeInteger(slot) && slot >= 0

/** Read-only SDK boundary. Null means wait for finality, never permission to retry payment. */
export async function finalizedEcvrfPurchase<A extends EcvrfAdmission, D extends EcvrfDelivery>(
  { data, finalized }: EcvrfSnapshot<A, D>,
  sdk: EcvrfVerifier<A, D>,
): Promise<VerifiedTicket | null> {
  if (data.provider !== "ecvrf" || data.replayRule !== "ecvrf-1" || !data.ecvrf)
    throw new Error("Expected an ECVRF purchase snapshot")
  const { admission, settlement, candidates } = data.ecvrf
  if (
    admission.ticket !== data.id ||
    admission.buyer !== data.buyer ||
    admission.pool !== data.pool ||
    admission.nonce !== data.requestId ||
    admission.currency !== data.payment.mint ||
    admission.amount !== data.payment.amount ||
    !isSlot(data.requestSlot) ||
    admission.acceptedSlot !== String(data.requestSlot) ||
    !isSlot(data.updatedSlot) ||
    data.updatedSlot < data.requestSlot ||
    !/^(0|[1-9][0-9]*)$/.test(admission.deadlineSlot) ||
    BigInt(admission.deadlineSlot) <= BigInt(data.requestSlot)
  )
    throw new Error("Indexer snapshot differs from ECVRF admission")
  if (!finalized || !isSlot(finalized.slot) || data.updatedSlot > finalized.slot) return null

  if (data.status === "settled" || data.status === "boughtBack") {
    if (!settlement || !isSlot(settlement.slot) || settlement.slot < data.requestSlot)
      throw new Error("Missing ECVRF settlement")
    if (settlement.slot > finalized.slot) return null
    const winner = await sdk.verifyEcvrfFinalizedDelivery(admission, settlement, candidates)
    if (winner.asset !== settlement.asset || winner.asset !== data.asset)
      throw new Error("ECVRF delivery differs from indexed asset")
    return { status: "delivered", admission, settlement }
  }
  if (settlement) throw new Error("Unexpected ECVRF settlement")

  const { ticket } = await sdk.readEcvrfAdmissionState(admission)
  if (data.status === "refunded") {
    if (!("refunded" in ticket.state)) return null
    const { claim } = data
    if (claim?.slot === undefined || claim.slot > finalized.slot || !ticket.claimed)
      return { status: "refundPendingClaim", admission }
    if (
      !isSlot(claim.slot) ||
      claim.slot < data.updatedSlot ||
      !claim.refunded ||
      claim.recipient !== admission.buyer ||
      claim.payment.mint !== admission.currency ||
      claim.payment.amount !== admission.amount ||
      !claim.signature
    )
      throw new Error("Invalid ECVRF claim")
    return { status: "refunded", admission, claimSignature: claim.signature }
  }
  if (data.status !== "pending") throw new Error("Unexpected ECVRF purchase status")
  if (!("pending" in ticket.state)) return null
  const expired = BigInt(finalized.slot) >= BigInt(admission.deadlineSlot)
  return { status: expired ? "refundable" : "admitted", admission }
}

export interface PurchaseChain {
  active(): boolean
  ticket(scope: Readonly<PurchaseScope & { nonce: string }>): string
  // Validate on the pinned cluster with finalized RPC. Use the contracts SDK for proof and delivery.
  // After signing, absence requires a finalized failure or expiry and no admission for the ticket.
  read: PurchaseReader
  // Verify the quote, purchase instruction and returned wallet message. This step never broadcasts.
  signPurchase(
    target: PurchaseTarget,
    payment: Payment,
  ): Promise<
    Pick<Submission, "signature" | "lastValidBlockHeight"> & { broadcast(): Promise<void> }
  >
}

interface PurchaseServices extends PurchaseChain {
  storage: Pick<Storage, "getItem" | "setItem">
  lock<T>(key: string, run: () => Promise<T>): Promise<T>
  random: (bytes: Uint8Array<ArrayBuffer>) => Uint8Array
}

function checkPayment(payment: Payment) {
  if (
    !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(payment.currency) ||
    !/^[1-9][0-9]{0,19}$/.test(payment.amount) ||
    BigInt(payment.amount) > 0xffff_ffff_ffff_ffffn
  )
    throw new Error("Invalid purchase price")
}

function checkSubmission(submission: Submission) {
  checkPayment(submission.payment)
  if (
    !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(submission.signature) ||
    !Number.isSafeInteger(submission.lastValidBlockHeight) ||
    submission.lastValidBlockHeight <= 0
  )
    throw new Error("Invalid signed purchase")
}

export function browserPaidPurchase(scope: PurchaseScope, chain: PurchaseChain) {
  return paidPurchase(scope, {
    ...chain,
    storage: localStorage,
    random: (bytes) => crypto.getRandomValues(bytes),
    lock(key, run) {
      return navigator.locks.request(key, { ifAvailable: true }, (lock) => {
        if (!lock) throw new Error("A purchase is already running in another tab")
        return run()
      })
    },
  })
}

/** Stateful client for the ECVRF purchase. The Web caller binds services to one wallet and pool. */
export function paidPurchase(scope: PurchaseScope, services: PurchaseServices) {
  const { genesis, program, deployment, pool, buyer } = scope
  const key = ["luster-ecvrf", genesis, program, deployment, pool, buyer].join(":")
  function assertActive() {
    if (!services.active()) throw new Error("Draw account or network changed")
  }
  function load(): PurchaseIntent | null {
    const value = services.storage.getItem(key)
    if (value === null) return null
    const intent = JSON.parse(value) as PurchaseIntent
    fromHex(intent.requestId)
    if (intent.submission) checkSubmission(intent.submission)
    return intent
  }
  function save(intent: PurchaseIntent) {
    services.storage.setItem(key, JSON.stringify(intent))
  }
  function targetFor(nonce: string): PurchaseTarget {
    const context = Object.freeze({ genesis, program, deployment, pool, buyer, nonce })
    return Object.freeze({ ...context, ticket: services.ticket(context) })
  }

  async function read(intent: PurchaseIntent, target: PurchaseTarget) {
    assertActive()
    const submission = intent.submission
    const result = await services.read(target, submission)
    assertActive()
    if (result.status === "absent") return { status: "ready" as const, target }
    if (result.status === "pending") {
      if (!submission) throw new Error("Missing signed purchase")
      return { status: "pending" as const, target, signature: submission.signature }
    }
    assertPurchaseAdmission(target, submission, result.admission)
    return { ...result, target }
  }

  return {
    async resume() {
      assertActive()
      const intent = load()
      return intent && read(intent, targetFor(intent.requestId))
    },
    async purchase(shown: Payment) {
      const payment = Object.freeze({ currency: shown.currency, amount: shown.amount })
      checkPayment(payment)
      return services.lock(key, async () => {
        assertActive()
        const existing = load()
        const intent = existing ?? ensureIntent({}, services.random)
        const target = targetFor(intent.requestId)
        const state = await read(intent, target)
        if (state.status !== "ready") return state
        if (!existing) save(intent)
        const signed = await services.signPurchase(target, payment)
        assertActive()
        const submission = {
          signature: signed.signature,
          lastValidBlockHeight: signed.lastValidBlockHeight,
          payment,
        }
        checkSubmission(submission)
        save({ ...intent, submission })
        await signed.broadcast()
        assertActive()
        return { status: "pending" as const, target, signature: submission.signature }
      })
    },
    async startNext(completedTicket: string) {
      return services.lock(key, async () => {
        assertActive()
        const intent = load()
        if (!intent) throw new Error("No completed purchase")
        const target = targetFor(intent.requestId)
        if (target.ticket !== completedTicket) throw new Error("Draw ticket changed")
        const state = await read(intent, target)
        if (state.status !== "delivered" && state.status !== "refunded")
          throw new Error("The purchase is still open")
        const next = ensureIntent({}, services.random)
        if (next.requestId === intent.requestId) throw new Error("Draw request ID was reused")
        save(next)
        return targetFor(next.requestId)
      })
    },
  }
}
