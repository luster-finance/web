import config from "./contracts/clusters.json" with { type: "json" }

/** The one network the site runs on. `programId` is the draw program; a test compares it with the SDK's IDL. */
export const clusters = config
export type Cluster = keyof typeof config

/** The newest transaction version the site reads. A read of a newer one gets an RPC error, not the transaction. */
export const MAX_TRANSACTION_VERSION = 1
