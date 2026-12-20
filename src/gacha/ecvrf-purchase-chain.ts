import { Buffer } from "buffer"

import { ed25519 } from "@noble/curves/ed25519"
import {
  getCreateAssociatedTokenIdempotentInstructionAsync,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token"
import { address, createNoopSigner, isSignerRole, isWritableRole } from "@solana/kit"
import { PublicKey, Transaction, TransactionInstruction, type Connection } from "@solana/web3.js"
import bs58 from "bs58"

import type { SignedQuote } from "../contracts/coin-nft"
import { fromHex } from "../nft"
import { SOL_MINT } from "../pay/quote"
import {
  assertPurchaseAdmission,
  finalizedEcvrfPurchase,
  type EcvrfAdmission,
  type EcvrfDelivery,
  type EcvrfSnapshot,
  type EcvrfVerifier,
  type PurchaseChain,
  type PurchaseReader,
  type PurchaseScope,
} from "./paid-purchase"

type FinalizedConnection = Pick<
  Connection,
  "getGenesisHash" | "getAccountInfo" | "getSignatureStatuses" | "getEpochInfo"
>

type FixedEcvrfSdk<A extends EcvrfAdmission, D extends EcvrfDelivery> = {
  gachaProgram: PublicKey
  machineTicket(pool: PublicKey, buyer: PublicKey, nonce: Uint8Array): PublicKey
  decodeQuote(quote: Uint8Array): {
    program: PublicKey
    buyer: PublicKey
    mint: PublicKey
    amount: bigint
    treasury: PublicKey
    expiresAt: bigint
  }
  encodeEcvrfQuote(
    connection: Connection,
    pool: PublicKey,
    fields: {
      buyer: PublicKey
      mint: PublicKey
      amount: bigint
      expiresAt: number
      requestId: Uint8Array
    },
  ): Promise<Uint8Array>
  requestEcvrfInstructions(
    connection: Connection,
    pool: PublicKey,
    buyer: PublicKey,
    nonce: Uint8Array,
    quote: SignedQuote,
  ): Promise<TransactionInstruction[]>
  readEcvrfAdmissionState(
    connection: Connection,
    admission: A,
  ): ReturnType<EcvrfVerifier<A, D>["readEcvrfAdmissionState"]>
  verifyEcvrfFinalizedDelivery(
    connection: Connection,
    ...input: Parameters<EcvrfVerifier<A, D>["verifyEcvrfFinalizedDelivery"]>
  ): ReturnType<EcvrfVerifier<A, D>["verifyEcvrfFinalizedDelivery"]>
}

/** Use the authorized fixed pool, quote issuer and wallet scope supplied by the caller. */
export function bindEcvrfPurchaseChain<A extends EcvrfAdmission, D extends EcvrfDelivery>(
  scope: PurchaseScope,
  options: {
    connection: Connection
    sdk: FixedEcvrfSdk<A, D>
    draw: (ticket: string) => Promise<EcvrfSnapshot<A, D> | null>
    quoteSigner: PublicKey
    quote: (...input: Parameters<PurchaseChain["signPurchase"]>) => Promise<SignedQuote>
    active: () => boolean
    signTransaction(bytes: Uint8Array, buyer: string): Promise<Uint8Array>
  },
): PurchaseChain {
  const { connection, sdk } = options
  if (sdk.gachaProgram.toBase58() !== scope.program)
    throw new Error("Draw program differs from SDK")
  const pool = new PublicKey(scope.pool)
  const buyer = new PublicKey(scope.buyer)
  return {
    active: options.active,
    ticket: ({ nonce }) => sdk.machineTicket(pool, buyer, fromHex(nonce)).toBase58(),
    read: bindEcvrfPurchaseReader({
      connection,
      draw: options.draw,
      readEcvrfAdmissionState: (admission) => sdk.readEcvrfAdmissionState(connection, admission),
      verifyEcvrfFinalizedDelivery: (...input) =>
        sdk.verifyEcvrfFinalizedDelivery(connection, ...input),
    }),
    async signPurchase(target, shown) {
      if ((await connection.getGenesisHash()) !== scope.genesis)
        throw new Error("Draw RPC is on a different cluster")
      const nonce = fromHex(target.nonce)
      if (sdk.machineTicket(pool, buyer, nonce).toBase58() !== target.ticket)
        throw new Error("Purchase ticket differs from SDK")
      const signedQuote = await options.quote(target, shown)
      const quote = sdk.decodeQuote(signedQuote.quote)
      const mint = quote.mint
      const currency = mint.toBase58()
      const expiresAt = Number(quote.expiresAt)
      if (
        !quote.program.equals(sdk.gachaProgram) ||
        !quote.buyer.equals(buyer) ||
        quote.treasury.toBase58() !== target.ticket ||
        currency !== shown.currency ||
        quote.amount.toString() !== shown.amount ||
        !Number.isSafeInteger(expiresAt) ||
        expiresAt <= Math.floor(Date.now() / 1000) ||
        !signedQuote.quoteSigner.equals(options.quoteSigner) ||
        !ed25519.verify(signedQuote.signature, signedQuote.quote, options.quoteSigner.toBytes(), {
          zip215: false,
        })
      )
        throw new Error("Signed quote differs from the displayed purchase")
      const expected = await sdk.encodeEcvrfQuote(connection, pool, {
        buyer,
        mint,
        amount: quote.amount,
        expiresAt,
        requestId: nonce,
      })
      if (!Buffer.from(expected).equals(signedQuote.quote))
        throw new Error("Signed quote differs from the current draw")

      const instructions: TransactionInstruction[] = []
      if (currency !== SOL_MINT) {
        const { tokenProgram } = signedQuote
        const info = await connection.getAccountInfo(mint, "finalized")
        if (
          !tokenProgram ||
          tokenProgram.toBase58() !== TOKEN_PROGRAM_ADDRESS ||
          !info?.owner.equals(tokenProgram)
        )
          throw new Error("Unsupported draw payment mint")
        const escrow = await getCreateAssociatedTokenIdempotentInstructionAsync({
          payer: createNoopSigner(address(scope.buyer)),
          owner: address(target.ticket),
          mint: address(currency),
          tokenProgram: address(TOKEN_PROGRAM_ADDRESS),
        })
        instructions.push(
          new TransactionInstruction({
            programId: new PublicKey(escrow.programAddress),
            keys: escrow.accounts.map(({ address, role }) => ({
              pubkey: new PublicKey(address),
              isSigner: isSignerRole(role),
              isWritable: isWritableRole(role),
            })),
            data: Buffer.from(escrow.data),
          }),
        )
      }
      instructions.push(
        ...(await sdk.requestEcvrfInstructions(connection, pool, buyer, nonce, signedQuote)),
      )
      const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("finalized")
      if (!options.active()) throw new Error("Draw account or network changed")
      if (expiresAt <= Math.floor(Date.now() / 1000)) throw new Error("Purchase quote expired")
      const prepared = new Transaction({ feePayer: buyer, blockhash, lastValidBlockHeight }).add(
        ...instructions,
      )
      const signedBytes = await options.signTransaction(
        prepared.serialize({ requireAllSignatures: false, verifySignatures: false }),
        scope.buyer,
      )
      const signed = Transaction.from(signedBytes)
      if (
        !signed.signature ||
        !signed.serializeMessage().equals(prepared.serializeMessage()) ||
        !signed.verifySignatures()
      )
        throw new Error("The wallet returned a transaction that differs from the one shown")
      return {
        signature: bs58.encode(signed.signature),
        lastValidBlockHeight,
        async broadcast() {
          if (!options.active()) throw new Error("Draw account or network changed")
          await connection.sendRawTransaction(signedBytes, { preflightCommitment: "confirmed" })
        },
      }
    },
  }
}

export function bindEcvrfPurchaseReader<A extends EcvrfAdmission, D extends EcvrfDelivery>({
  connection,
  draw,
  readEcvrfAdmissionState,
  verifyEcvrfFinalizedDelivery,
}: EcvrfVerifier<A, D> & {
  connection: FinalizedConnection
  draw: (ticket: string) => Promise<EcvrfSnapshot<A, D> | null>
}): PurchaseReader {
  return async (target, submission) => {
    if ((await connection.getGenesisHash()) !== target.genesis)
      throw new Error("Draw RPC is on a different cluster")

    const indexed = await draw(target.ticket)
    if (indexed) {
      assertPurchaseAdmission(target, submission, indexed.data.ecvrf?.admission)
      const observation = await finalizedEcvrfPurchase(indexed, {
        readEcvrfAdmissionState,
        verifyEcvrfFinalizedDelivery,
      })
      return observation ?? { status: "pending" }
    }

    const ticket = new PublicKey(target.ticket)
    if (!submission) {
      if (await connection.getAccountInfo(ticket, "finalized"))
        throw new Error("This draw already has a ticket")
      return { status: "absent" }
    }

    const {
      value: [status],
    } = await connection.getSignatureStatuses([submission.signature], {
      searchTransactionHistory: true,
    })
    let minContextSlot: number
    if (status) {
      if (status.confirmationStatus !== "finalized" || status.err === null)
        return { status: "pending" }
      minContextSlot = status.slot
    } else {
      const height = await connection.getEpochInfo("finalized")
      if (height.blockHeight === undefined || height.blockHeight <= submission.lastValidBlockHeight)
        return { status: "pending" }
      minContextSlot = height.absoluteSlot
    }

    const account = await connection.getAccountInfo(ticket, {
      commitment: "finalized",
      minContextSlot,
    })
    return { status: account ? "pending" : "absent" }
  }
}
