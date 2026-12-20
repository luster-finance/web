import { expect, spyOn, test } from "bun:test"

import { ed25519 } from "@noble/curves/ed25519"
import { ASSOCIATED_TOKEN_PROGRAM_ADDRESS, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token"
import {
  Connection,
  Ed25519Program,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js"

import { bindEcvrfPurchaseChain, bindEcvrfPurchaseReader } from "../src/gacha/ecvrf-purchase-chain"
import type { EcvrfSnapshot } from "../src/gacha/paid-purchase"
import { SOL_MINT } from "../src/pay/quote"
import proof from "./fixtures/ecvrf-localnet-proof.json"
import { fixtureTicket } from "./fixtures/ecvrf-ticket"

const { admission, settlement } = proof
const recordedQuoteExpiry = 1797010687
const target = {
  genesis: "fixture-localnet",
  program: admission.program,
  deployment: admission.deployment,
  pool: admission.pool,
  buyer: admission.buyer,
  nonce: admission.nonce,
  ticket: admission.ticket,
}
const submission = {
  signature: admission.signature,
  lastValidBlockHeight: 120,
  payment: { currency: admission.currency, amount: admission.amount },
}
type Snapshot = EcvrfSnapshot<typeof admission, typeof settlement>

test("an indexer miss is not a second approval while the signed purchase may still land", async () => {
  let blockHeight = 120
  let ticketExists = false
  const read = bindEcvrfPurchaseReader({
    connection: {
      async getGenesisHash() {
        return target.genesis
      },
      async getSignatureStatuses() {
        return { context: { slot: 80 }, value: [null] }
      },
      async getEpochInfo() {
        return { absoluteSlot: 80, blockHeight, epoch: 0, slotIndex: 0, slotsInEpoch: 80 }
      },
      async getAccountInfo(ticket, config) {
        expect(ticket.toBase58()).toBe(target.ticket)
        expect(config).toEqual({ commitment: "finalized", minContextSlot: 80 })
        return ticketExists
          ? {
              executable: false,
              owner: new PublicKey(target.program),
              lamports: 1,
              data: Buffer.alloc(0),
            }
          : null
      },
    },
    async draw() {
      return null
    },
    async readEcvrfAdmissionState() {
      throw new Error("No indexed admission")
    },
    async verifyEcvrfFinalizedDelivery() {
      throw new Error("No indexed settlement")
    },
  })

  expect(await read(target, submission)).toEqual({ status: "pending" })
  blockHeight++
  ticketExists = true
  expect(await read(target, submission)).toEqual({ status: "pending" })
  ticketExists = false
  expect(await read(target, submission)).toEqual({ status: "absent" })
})

test("the reader follows the exact Draw and separates a refund from finalized principal return", async () => {
  let claimed = false
  const claim = {
    recipient: admission.buyer,
    payment: { mint: admission.currency, amount: admission.amount },
    refunded: true,
    signature: settlement.signature,
    slot: settlement.slot + 1,
  }
  const snapshot: Snapshot = {
    finalized: { slot: claim.slot - 1 },
    data: {
      id: target.ticket,
      pool: target.pool,
      buyer: target.buyer,
      requestId: target.nonce,
      provider: "ecvrf",
      replayRule: "ecvrf-1",
      requestSlot: Number(admission.acceptedSlot),
      updatedSlot: Number(admission.deadlineSlot),
      status: "refunded",
      payment: claim.payment,
      asset: null,
      ecvrf: { admission, settlement: null, candidates: [] },
      claim,
    },
  }
  snapshot.finalized = { slot: snapshot.data.updatedSlot }
  claim.slot = snapshot.data.updatedSlot + 1
  const read = bindEcvrfPurchaseReader({
    connection: {
      async getGenesisHash() {
        return target.genesis
      },
      async getSignatureStatuses() {
        throw new Error("Indexed admission is already available")
      },
      async getEpochInfo() {
        throw new Error("Indexed admission is already available")
      },
      async getAccountInfo() {
        throw new Error("SDK verifies the receipt")
      },
    },
    async draw(ticket) {
      expect(ticket).toBe(
        fixtureTicket(
          new PublicKey(target.pool),
          new PublicKey(target.buyer),
          Buffer.from(target.nonce, "hex"),
        ).toBase58(),
      )
      return snapshot
    },
    async readEcvrfAdmissionState() {
      return { ticket: { state: { refunded: {} }, claimed } }
    },
    async verifyEcvrfFinalizedDelivery() {
      throw new Error("Refund is not a delivery")
    },
  })
  expect(await read(target, submission)).toMatchObject({ status: "refundPendingClaim" })
  claimed = true
  expect(await read(target, submission)).toMatchObject({ status: "refundPendingClaim" })
  snapshot.finalized = { slot: claim.slot }
  expect(await read(target, submission)).toMatchObject({
    status: "refunded",
    claimSignature: claim.signature,
  })
})

function purchaseHarness(
  currency: string,
  amount: string,
  {
    quoteAmount = amount,
    changeMessage = false,
    recorded = false,
    recordedIssuer = admission.quoteSigner,
  } = {},
) {
  const wallet = Keypair.generate()
  const issuer = Keypair.generate()
  const buyer = recorded ? new PublicKey(admission.buyer) : wallet.publicKey
  const quoteSigner = recorded ? new PublicKey(recordedIssuer) : issuer.publicKey
  const sale = { ...target, buyer: buyer.toBase58() }
  const program = new PublicKey(sale.program)
  const pool = new PublicKey(sale.pool)
  const nonce = Buffer.from(sale.nonce, "hex")
  sale.ticket = fixtureTicket(pool, buyer, nonce).toBase58()
  const tokenProgram = new PublicKey(TOKEN_PROGRAM_ADDRESS)
  const expiresAt = recorded ? recordedQuoteExpiry : Math.floor(Date.now() / 1000) + 60
  const boundQuote = (units: bigint, expiry: number) =>
    recorded
      ? Buffer.from(admission.quote, "hex")
      : Buffer.from(JSON.stringify([sale.ticket, currency, units.toString(), expiry]))
  const calls = { approvals: [] as Transaction[], broadcasts: [] as Transaction[] }
  const connection = Object.assign(new Connection("http://127.0.0.1:8899"), {
    async getGenesisHash() {
      return sale.genesis
    },
    async getAccountInfo(mint: PublicKey) {
      expect(mint.toBase58()).toBe(currency)
      return { executable: false, owner: tokenProgram, lamports: 1, data: Buffer.alloc(0) }
    },
    async getLatestBlockhash() {
      return { blockhash: sale.pool, lastValidBlockHeight: 120 }
    },
    async sendRawTransaction(bytes: Uint8Array) {
      calls.broadcasts.push(Transaction.from(bytes))
      return admission.signature
    },
  })
  const chain = bindEcvrfPurchaseChain<typeof admission, typeof settlement>(sale, {
    connection,
    active: () => true,
    async draw() {
      return null
    },
    quoteSigner,
    async quote() {
      const quote = boundQuote(BigInt(quoteAmount), expiresAt)
      return {
        quote,
        quoteSigner,
        signature: recorded
          ? Buffer.from(admission.quoteSignature, "hex")
          : ed25519.sign(quote, issuer.secretKey.subarray(0, 32)),
        tokenProgram: currency === SOL_MINT ? undefined : tokenProgram,
      }
    },
    sdk: {
      gachaProgram: program,
      machineTicket: fixtureTicket,
      decodeQuote(bytes) {
        expect(bytes).toEqual(boundQuote(BigInt(quoteAmount), expiresAt))
        return {
          program,
          buyer,
          mint: new PublicKey(currency),
          treasury: new PublicKey(sale.ticket),
          amount: BigInt(quoteAmount),
          expiresAt: BigInt(expiresAt),
        }
      },
      async encodeEcvrfQuote(_connection, requestedPool, fields) {
        expect(requestedPool.equals(pool)).toBe(true)
        expect(fields.requestId).toEqual(new Uint8Array(nonce))
        expect(fields.buyer.equals(buyer)).toBe(true)
        expect(fields.mint.toBase58()).toBe(currency)
        expect(fields.amount.toString()).toBe(amount)
        expect(fields.expiresAt).toBe(expiresAt)
        return boundQuote(fields.amount, fields.expiresAt)
      },
      async requestEcvrfInstructions(_connection, _pool, payer, _nonce, paid) {
        return [
          Ed25519Program.createInstructionWithPublicKey({
            publicKey: quoteSigner.toBytes(),
            message: paid.quote,
            signature: paid.signature,
          }),
          new TransactionInstruction({
            programId: program,
            keys: [{ pubkey: payer, isSigner: true, isWritable: true }],
          }),
        ]
      },
      async readEcvrfAdmissionState() {
        throw new Error("Purchase has not been broadcast")
      },
      async verifyEcvrfFinalizedDelivery() {
        throw new Error("Purchase has not been broadcast")
      },
    },
    async signTransaction(bytes, address) {
      expect(address).toBe(sale.buyer)
      const tx = Transaction.from(bytes)
      calls.approvals.push(tx)
      if (recorded) throw new Error("Recorded fixture stopped before wallet signing")
      if (changeMessage) tx.recentBlockhash = program.toBase58()
      tx.sign(wallet)
      return tx.serialize()
    },
  })
  return { prepare: () => chain.signPurchase(sale, { currency, amount }), calls }
}

test("the recorded contract quote reaches exactly one wallet approval without a send", async () => {
  const clock = spyOn(Date, "now").mockReturnValue((recordedQuoteExpiry - 1) * 1000)
  try {
    const { prepare, calls } = purchaseHarness(admission.currency, admission.amount, {
      recorded: true,
    })
    expect(await prepare().catch((error: unknown) => error)).toHaveProperty(
      "message",
      "Recorded fixture stopped before wallet signing",
    )
    expect(calls.approvals).toHaveLength(1)
    expect(calls.broadcasts).toHaveLength(0)
    expect(calls.approvals[0]?.feePayer?.toBase58()).toBe(admission.buyer)

    const wrongIssuer = purchaseHarness(admission.currency, admission.amount, {
      recorded: true,
      recordedIssuer: admission.buyer,
    })
    expect(await wrongIssuer.prepare().catch((error: unknown) => error)).toHaveProperty(
      "message",
      "Signed quote differs from the displayed purchase",
    )
    expect(wrongIssuer.calls.approvals).toHaveLength(0)
    expect(wrongIssuer.calls.broadcasts).toHaveLength(0)

    clock.mockReturnValue(recordedQuoteExpiry * 1000)
    const expired = purchaseHarness(admission.currency, admission.amount, { recorded: true })
    expect(await expired.prepare().catch((error: unknown) => error)).toHaveProperty(
      "message",
      "Signed quote differs from the displayed purchase",
    )
    expect(expired.calls.approvals).toHaveLength(0)
    expect(expired.calls.broadcasts).toHaveLength(0)
  } finally {
    clock.mockRestore()
  }
})

test("SPL escrow setup and request share one exact buyer approval before broadcasting", async () => {
  const { prepare, calls } = purchaseHarness(admission.currency, admission.amount)
  const signed = await prepare()
  expect(calls.broadcasts).toHaveLength(0)
  expect(calls.approvals).toHaveLength(1)
  expect(calls.approvals[0]?.instructions.map(({ programId }) => programId.toBase58())).toEqual([
    ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
    Ed25519Program.programId.toBase58(),
    admission.program,
  ])
  await signed.broadcast()
  expect(calls.broadcasts).toHaveLength(1)
})

test("a changed price prompts no approval, and an edited wallet message is never sent", async () => {
  const stale = purchaseHarness(SOL_MINT, "100", { quoteAmount: "101" })
  expect(await stale.prepare().catch((error: unknown) => error)).toHaveProperty(
    "message",
    "Signed quote differs from the displayed purchase",
  )
  expect(stale.calls.approvals).toHaveLength(0)
  const edited = purchaseHarness(SOL_MINT, "100", { changeMessage: true })
  expect(await edited.prepare().catch((error: unknown) => error)).toHaveProperty(
    "message",
    "The wallet returned a transaction that differs from the one shown",
  )
  expect(edited.calls.approvals).toHaveLength(1)
  expect(edited.calls.broadcasts).toHaveLength(0)
})
