import type { SettlerApi } from "./settler-api.ts"

/** Workers rate limiting binding. The counts are approximate and separate in each Cloudflare location. */
export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>
}

export interface ClientErrorLimits {
  CLIENT_ERROR_IP_LIMITER?: RateLimiter
  CLIENT_ERROR_TOTAL_LIMITER?: RateLimiter
}

export interface GachaEnv {
  /** Buyers who may get a quote: "*" for everyone, or public addresses separated by commas. */
  QUOTE_BUYERS?: string
  /** "compatible" during the advance release, then "timed-only" from tester reopening. */
  QUOTE_REQUEST_ID?: string
  /** "1" at public reopening after the settlement Worker has CLOSE_TICKETS=all. */
  DRAW_RENT_RETURN?: string
  QUOTE_SIGNING_KEY?: string
  /** Solana RPC URLs separated by commas, tried in order. The index reads the same setting. */
  V3_RPC_URLS?: string
  /** Quotes for "*" need all three limiters. */
  QUOTE_IP_LIMITER?: RateLimiter
  QUOTE_BUYER_LIMITER?: RateLimiter
  QUOTE_TOTAL_LIMITER?: RateLimiter
  /** Service Binding to the settlement Worker. */
  SETTLER?: SettlerApi
}

export const showRentReturn = ({ DRAW_RENT_RETURN }: GachaEnv) => DRAW_RENT_RETURN === "1"

export interface ProofEnv {
  ECVRF_PROOFS?: import("./ecvrf-proofs").ProofBucket
}
