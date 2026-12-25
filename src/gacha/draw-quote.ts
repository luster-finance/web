// Browser client for the draw API (/api/gacha/*, served by worker/gacha.ts). Times are Unix seconds.
import type { SignedQuote } from "../contracts/idl/sdk/payments.mts"

export type IntakeReply = { state: "open" | "stopped" | "unavailable" }
export type DrawQuoteReply =
  | {
      state: "signed"
      /** When the Worker answered. Measure the time left from here, not from the device clock. */
      serverTime: number
      expiresAt: number
      /** Lamports, as a decimal string. */
      amount: string
      /** The signed bytes and their signature, in base64. */
      quote: string
      signature: string
      signer: string
    }
  /** "limited": too many requests from this buyer or network in the last minute. */
  | { state: "stopped"; reason?: "QuoteTtlTooLong" }
  | { state: "reload"; reason: "LegacyRequestId" }
  | { state: "unavailable" | "limited" }

export class DrawQuoteRejected extends Error {
  constructor(readonly reason: "QuoteTtlTooLong" | "LegacyRequestId") {
    super("No draw quote was issued")
  }
}

/** The service signs for 90 seconds. The settlement Worker reserves 120 at most, so a longer quote is not one of ours. */
const LONGEST_SECONDS = 120

/** Whether Luster takes new draws now. Rejects when nobody can tell. */
export async function readIntake(
  signal?: AbortSignal,
  buyer?: string | null,
): Promise<"open" | "paused"> {
  const response = await fetch("/api/gacha/status", {
    signal,
    headers: buyer ? { "x-draw-buyer": buyer } : undefined,
  })
  const { state }: IntakeReply = await response.json()
  if (state === "open") return "open"
  if (state === "stopped") return "paused"
  throw new Error("The draw status is unavailable")
}

/**
 * Gets a fresh signed quote for one draw. Rejects unless the signed bytes charge `price`, the lamports the page
 * shows, so the wallet never opens for another amount.
 */
export async function requestDrawQuote({
  buyer,
  requestId,
  price,
  signal,
}: {
  buyer: string
  requestId: string
  price: number
  signal?: AbortSignal
}): Promise<SignedQuote & { serverTime: number; expiresAt: number }> {
  const [response, { decodeQuote }, { PublicKey }] = await Promise.all([
    fetch("/api/gacha/quote", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ buyer, requestId }),
      signal,
    }),
    import("../contracts/idl/sdk/payments.mts"),
    import("@solana/web3.js"),
  ])
  const reply: DrawQuoteReply = await response.json()
  if (reply.state === "reload" && reply.reason === "LegacyRequestId")
    throw new DrawQuoteRejected(reply.reason)
  if (reply.state === "stopped" && reply.reason === "QuoteTtlTooLong")
    throw new DrawQuoteRejected(reply.reason)
  if (reply.state !== "signed") throw new Error("No draw quote was issued")
  const quote = fromBase64(reply.quote)
  const signed = decodeQuote(quote)
  if (signed.amount !== BigInt(price)) throw new Error("The quote differs from the price shown")
  const expiresAt = Number(signed.expiresAt)
  const left = expiresAt - reply.serverTime
  if (!(left > 0 && left <= LONGEST_SECONDS)) throw new Error("The quote has an unexpected expiry")
  return {
    quote,
    signature: fromBase64(reply.signature),
    quoteSigner: new PublicKey(reply.signer),
    serverTime: reply.serverTime,
    expiresAt,
  }
}

const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
