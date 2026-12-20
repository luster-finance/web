import { expect, test } from "bun:test"

import { PublicKey } from "@solana/web3.js"

import {
  finalizedEcvrfPurchase,
  paidPurchase,
  type PurchaseReader,
  type PurchaseTarget,
} from "../src/gacha/paid-purchase"
import { fromHex } from "../src/nft"
import proof from "./fixtures/ecvrf-localnet-proof.json"
import { fixtureTicket } from "./fixtures/ecvrf-ticket"

// Finalized localnet example from luster-finance/contracts at d81f83bb284a68470634839209ef91dda8829608.
// The reader in these tests supplies verified observations. No RPC or wallet runs here.
const { admission, settlement } = proof
const scope = {
  genesis: "fixture-localnet",
  program: admission.program,
  deployment: admission.deployment,
  pool: admission.pool,
  buyer: admission.buyer,
}
const payment = { currency: admission.currency, amount: admission.amount }
const delivered = { status: "delivered", admission, settlement } as const

async function rejects(promise: Promise<unknown>, message: string) {
  const error = await promise.catch((cause: unknown) => cause)
  expect(error).toBeInstanceOf(Error)
  expect(error).toHaveProperty("message", message)
}

function harness() {
  const saved = new Map<string, string>()
  const calls = { sign: 0, broadcast: 0 }
  let reading: Awaited<ReturnType<PurchaseReader>> = { status: "absent" }
  let active = true
  let blocked = false
  let onSign = async () => {}
  let onBroadcast = async () => {}
  let onSave = () => {}
  let requests = 0
  const open = () =>
    paidPurchase(scope, {
      storage: {
        getItem: (key) => saved.get(key) ?? null,
        setItem: (key, value) => {
          onSave()
          saved.set(key, value)
        },
      },
      lock: async (_key, run) => {
        if (blocked) throw new Error("Purchase already running")
        blocked = true
        try {
          return await run()
        } finally {
          blocked = false
        }
      },
      active: () => active,
      random: (bytes) => {
        if (requests++) return bytes.fill(requests)
        bytes.set(Buffer.from(admission.nonce, "hex"))
        return bytes
      },
      ticket: ({ pool, buyer, nonce }) =>
        fixtureTicket(new PublicKey(pool), new PublicKey(buyer), fromHex(nonce)).toBase58(),
      read: async () => reading,
      signPurchase: async (target, shown) => {
        expect(target.ticket).toBe(admission.ticket)
        expect(shown).toEqual(payment)
        calls.sign++
        await onSign()
        return {
          signature: admission.signature,
          lastValidBlockHeight: 500,
          async broadcast() {
            calls.broadcast++
            await onBroadcast()
          },
        }
      },
    })
  return {
    calls,
    open,
    read(value: typeof reading) {
      reading = value
    },
    switchAccount() {
      active = false
    },
    sign(action: typeof onSign) {
      onSign = action
    },
    broadcast(action: typeof onBroadcast) {
      onBroadcast = action
    },
    save(action: typeof onSave) {
      onSave = action
    },
  }
}

test("purchase signs once and reload follows verified delivery without a wallet call", async () => {
  const h = harness()
  expect(await h.open().resume()).toBeNull()
  expect(await h.open().purchase(payment)).toMatchObject({
    status: "pending",
    target: { ticket: admission.ticket },
    signature: admission.signature,
  })
  h.read(delivered)
  expect(await h.open().resume()).toMatchObject({
    status: "delivered",
    admission: { buyer: scope.buyer, signature: admission.signature },
    settlement: { asset: settlement.asset, signature: settlement.signature },
  })
  expect(await h.open().purchase(payment)).toMatchObject({ status: "delivered" })
  expect(h.calls).toEqual({ sign: 1, broadcast: 1 })
})

test("a lost RPC response preserves the signed purchase and blocks a second charge", async () => {
  const h = harness()
  h.broadcast(async () => {
    throw new Error("RPC disconnected")
  })
  await rejects(h.open().purchase(payment), "RPC disconnected")
  h.read({ status: "pending" })
  expect(await h.open().purchase(payment)).toMatchObject({ status: "pending" })
  h.read(delivered)
  expect(await h.open().resume()).toMatchObject({ status: "delivered" })
  expect(h.calls).toEqual({ sign: 1, broadcast: 1 })
})

test("cancellation and a definitive failure both retry the same ticket", async () => {
  const h = harness()
  h.sign(async () => {
    throw new Error("Wallet cancelled")
  })
  await rejects(h.open().purchase(payment), "Wallet cancelled")
  expect(await h.open().resume()).toMatchObject({
    status: "ready",
    target: { nonce: admission.nonce },
  })
  expect(h.calls).toEqual({ sign: 1, broadcast: 0 })
  h.sign(async () => {})
  await h.open().purchase(payment)
  // The reader may report absence for a signed attempt only after finalized reconciliation.
  expect(await h.open().resume()).toMatchObject({
    status: "ready",
    target: { ticket: admission.ticket },
  })
  await h.open().purchase(payment)
  expect(h.calls).toEqual({ sign: 3, broadcast: 2 })
})

test("a second tab cannot sign while the purchase is awaiting approval", async () => {
  const h = harness()
  const asked = Promise.withResolvers<void>()
  const approve = Promise.withResolvers<void>()
  h.sign(async () => {
    asked.resolve()
    await approve.promise
  })
  const buying = h.open().purchase(payment)
  await asked.promise
  try {
    await rejects(h.open().purchase(payment), "Purchase already running")
  } finally {
    approve.resolve()
    await buying
  }
  expect(h.calls).toEqual({ sign: 1, broadcast: 1 })
})

test("account changes and failed storage stop submission", async () => {
  const switched = harness()
  switched.sign(async () => {
    switched.switchAccount()
  })
  await rejects(switched.open().purchase(payment), "Draw account or network changed")
  expect(switched.calls).toEqual({ sign: 1, broadcast: 0 })
  const unavailable = harness()
  unavailable.save(() => {
    throw new Error("Storage unavailable")
  })
  await rejects(unavailable.open().purchase(payment), "Storage unavailable")
  expect(unavailable.calls).toEqual({ sign: 0, broadcast: 0 })

  const lostStorage = harness()
  lostStorage.sign(async () => {
    lostStorage.save(() => {
      throw new Error("Storage unavailable")
    })
  })
  await rejects(lostStorage.open().purchase(payment), "Storage unavailable")
  expect(lostStorage.calls).toEqual({ sign: 1, broadcast: 0 })
})

test("the verified reader must return the exact admission and terms of this purchase", async () => {
  const h = harness()
  await h.open().purchase(payment)
  const mutations = {
    buyer: admission.pool,
    pool: admission.buyer,
    program: admission.pool,
    deployment: "other",
    nonce: "00".repeat(16),
    ticket: admission.pool,
    signature: settlement.signature,
    currency: admission.pool,
    amount: "1",
  } satisfies Partial<PurchaseTarget & typeof admission>
  for (const [field, value] of Object.entries(mutations)) {
    h.read({ ...delivered, admission: { ...admission, [field]: value } })
    await rejects(h.open().resume(), "Admission does not match this purchase")
  }
  expect(h.calls).toEqual({ sign: 1, broadcast: 1 })
})

test("another draw needs an explicit reset of the current completed ticket", async () => {
  const h = harness()
  await h.open().purchase(payment)
  h.read({ status: "refundable", admission })
  await rejects(h.open().startNext(admission.ticket), "The purchase is still open")
  h.read(delivered)
  const next = await h.open().startNext(admission.ticket)
  expect(next.ticket).not.toBe(admission.ticket)
  expect(next.nonce).not.toBe(admission.nonce)
  await rejects(h.open().startNext(admission.ticket), "Draw ticket changed")
  h.read({ status: "absent" })
  expect(await h.open().resume()).toEqual({ status: "ready", target: next })
  expect(h.calls).toEqual({ sign: 1, broadcast: 1 })
})

test("a verified expired purchase stays attached to its ticket during refund and claim", async () => {
  const h = harness()
  await h.open().purchase(payment)
  h.read({ status: "refundable", admission })
  expect(await h.open().purchase(payment)).toMatchObject({ status: "refundable" })
  h.read({ status: "refundPendingClaim", admission })
  expect(await h.open().resume()).toMatchObject({ status: "refundPendingClaim" })
  h.read({ status: "refunded", admission, claimSignature: settlement.signature })
  expect(await h.open().resume()).toMatchObject({
    status: "refunded",
    target: { ticket: admission.ticket },
    claimSignature: settlement.signature,
  })
  expect(h.calls).toEqual({ sign: 1, broadcast: 1 })
})

const purchasePayment = { mint: admission.currency, amount: admission.amount }
const indexed = {
  id: admission.ticket,
  pool: admission.pool,
  buyer: admission.buyer,
  requestId: admission.nonce,
  provider: "ecvrf" as const,
  replayRule: "ecvrf-1" as const,
  requestSlot: Number(admission.acceptedSlot),
  updatedSlot: settlement.slot,
  status: "settled" as const,
  asset: settlement.asset,
  payment: purchasePayment,
  ecvrf: proof,
}

test("the recorded delivery reaches the SDK only once its slot is finalized", async () => {
  let verifications = 0
  const sdk = {
    async readEcvrfAdmissionState() {
      throw new Error("Delivery uses the SDK's combined purchase and delivery verification")
    },
    async verifyEcvrfFinalizedDelivery(
      draw: typeof admission,
      delivery: typeof settlement,
      candidates: readonly (typeof proof.candidates)[number][],
    ) {
      expect(draw).toBe(admission)
      expect(delivery).toBe(settlement)
      expect(candidates).toBe(proof.candidates)
      verifications++
      return settlement
    },
  }
  const finalized = { slot: settlement.slot }
  expect(
    await finalizedEcvrfPurchase({ data: indexed, finalized: { slot: finalized.slot - 1 } }, sdk),
  ).toBeNull()
  expect(verifications).toBe(0)
  expect(await finalizedEcvrfPurchase({ data: indexed, finalized }, sdk)).toMatchObject({
    status: "delivered",
    admission: { ticket: admission.ticket, signature: admission.signature },
    settlement: { asset: settlement.asset, signature: settlement.signature },
  })
  await rejects(
    finalizedEcvrfPurchase(
      { data: indexed, finalized },
      {
        ...sdk,
        async verifyEcvrfFinalizedDelivery() {
          throw new Error("SDK rejected delivery")
        },
      },
    ),
    "SDK rejected delivery",
  )
  expect(verifications).toBe(1)
})

test("refund entitlement and the finalized return of principal stay distinct", async () => {
  const deadline = Number(admission.deadlineSlot)
  const read = async (
    slot: number,
    refunded: boolean,
    claim?: {
      slot: number
      recipient: string
      payment: typeof purchasePayment
      refunded: boolean
      signature: string
    },
  ) =>
    finalizedEcvrfPurchase(
      {
        finalized: { slot },
        data: {
          ...indexed,
          updatedSlot: refunded ? deadline : indexed.requestSlot,
          status: refunded ? "refunded" : "pending",
          asset: null,
          claim,
          ecvrf: { ...proof, settlement: null },
        },
      },
      {
        async readEcvrfAdmissionState() {
          return {
            ticket: { state: refunded ? { refunded: {} } : { pending: {} }, claimed: !!claim },
          }
        },
        async verifyEcvrfFinalizedDelivery() {
          throw new Error("A refund has no prize delivery")
        },
      },
    )
  expect(await read(deadline - 1, false)).toMatchObject({ status: "admitted" })
  expect(await read(deadline, false)).toMatchObject({ status: "refundable" })
  expect(await read(deadline, true)).toMatchObject({ status: "refundPendingClaim" })
  const claim = {
    slot: deadline + 1,
    recipient: admission.buyer,
    payment: purchasePayment,
    refunded: true,
    signature: settlement.signature,
  }
  expect(await read(deadline, true, claim)).toMatchObject({ status: "refundPendingClaim" })
  expect(await read(claim.slot, true, claim)).toMatchObject({
    status: "refunded",
    claimSignature: claim.signature,
  })
  await rejects(
    read(claim.slot, true, { ...claim, recipient: admission.pool }),
    "Invalid ECVRF claim",
  )
  await rejects(
    read(claim.slot, true, { ...claim, payment: { ...purchasePayment, amount: "1" } }),
    "Invalid ECVRF claim",
  )
})
