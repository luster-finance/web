import config from "./contracts/clusters.json" with { type: "json" }

/** The one network the site runs on. `programId` is the draw program; a test compares it with the SDK's IDL. */
export const clusters = config
export type Cluster = keyof typeof config
export const SOLANA_DEVNET = "solana:devnet"

/**
 * The newest transaction version the index reads. A read of a newer one gets an RPC error, not the transaction.
 * The purchase screens use `maxTransactionVersion` of the SDK. A test compares the two, because importing the SDK here
 * would load it wherever this file is used.
 */
export const MAX_TRANSACTION_VERSION = 1
