import type { SettlerApi } from "./settler-api.ts"

export interface PayEnv {
  COINGECKO_PLAN?: string
  COINGECKO_API_KEY?: string
  PAID_PROGRAM_ID?: string
  QUOTE_RECIPIENT?: string
  TICKET_PRICE_JPY?: string
  QUOTE_SIGNING_KEY?: string
  QUOTE_TTL_SECONDS?: string
}

export interface GachaEnv {
  /** Buyers who may get a quote: "*" for everyone, or public addresses separated by commas. */
  QUOTE_BUYERS?: string
  QUOTE_SIGNING_KEY?: string
  /** Solana RPC URLs separated by commas, tried in order. The index reads the same setting. */
  V3_RPC_URLS?: string
  /** Service Binding to the settlement Worker. */
  SETTLER?: SettlerApi
}
