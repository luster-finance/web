import { expect, test } from "bun:test"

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
import { encodeQuote, SOL_MINT } from "../src/pay/quote"
import proof from "./fixtures/ecvrf-localnet-proof.json"
import { fixtureTicket } from "./fixtures/ecvrf-ticket"

const { admission, settlement } = proof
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
  { quoteAmount = amount, changeMessage = false } = {},
) {
  const buyer = Keypair.generate()
  const issuer = Keypair.generate()
  const sale = { ...target, buyer: buyer.publicKey.toBase58() }
  const program = new PublicKey(sale.program)
  const pool = new PublicKey(sale.pool)
  const nonce = Buffer.from(sale.nonce, "hex")
  sale.ticket = fixtureTicket(pool, buyer.publicKey, nonce).toBase58()
  const tokenProgram = new PublicKey(TOKEN_PROGRAM_ADDRESS)
  // The SDK's bound quote bytes are supplied by the test. No quote server or Solana RPC is called.
  const binding = Buffer.from(admission.quoteBinding, "hex").subarray(0, 16)
  const boundQuote = (units: bigint, expiresAt: number) =>
    encodeQuote({
      programId: program.toBase58(),
      buyer: sale.buyer,
      mint: currency,
      amount: units,
      recipient: sale.ticket,
      expiresAt,
      requestId: binding,
    })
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
    quoteSigner: issuer.publicKey,
    async quote() {
      const quote = boundQuote(BigInt(quoteAmount), Math.floor(Date.now() / 1000) + 60)
      return {
        quote,
        quoteSigner: issuer.publicKey,
        signature: ed25519.sign(quote, issuer.secretKey.subarray(0, 32)),
        tokenProgram: currency === SOL_MINT ? undefined : tokenProgram,
      }
    },
    sdk: {
      gachaProgram: program,
      machineTicket: fixtureTicket,
      async encodeEcvrfQuote(_connection, requestedPool, fields) {
        expect(requestedPool.equals(pool)).toBe(true)
        expect(fields.requestId).toEqual(new Uint8Array(nonce))
        return boundQuote(fields.amount, fields.expiresAt)
      },
      async requestEcvrfInstructions(_connection, _pool, payer, _nonce, paid) {
        return [
          Ed25519Program.createInstructionWithPublicKey({
            publicKey: issuer.publicKey.toBytes(),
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
      if (changeMessage) tx.recentBlockhash = program.toBase58()
      tx.sign(buyer)
      return tx.serialize()
    },
  })
  return { prepare: () => chain.signPurchase(sale, { currency, amount }), calls }
}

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
