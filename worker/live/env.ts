import { httpIndexer, type Indexer } from "../indexer/client.ts"
import type { IndexEnv } from "../inventory/types"

// Worker configuration of the live data path. Without INDEXER_URL the site reads the D1 index as before and
// has no live feed and no trading.
export interface LiveEnv extends IndexEnv {
  COIN_METADATA_NETWORK?: string
  COIN_METADATA_ORIGIN?: string
  /** Private origin of the Luster indexer (luster-finance/contracts `indexer/`), e.g. https://indexer.internal. */
  INDEXER_URL?: string
  /** Optional weighted machine whose published odds and prize values appear on Market. */
  INDEXER_MACHINE_ID?: string
  /** Optional bearer token for a proxy in front of the indexer. A Workers secret. */
  INDEXER_TOKEN?: string
  /** "true" turns trading on. It also needs INDEXER_URL and MARKETPLACE_PROGRAM_ID. */
  MARKETPLACE_ENABLED?: string
  /** The marketplace program on this deployment's cluster. */
  MARKETPLACE_PROGRAM_ID?: string
}

export const indexerFrom = (env: LiveEnv): Indexer | null =>
  env.INDEXER_URL ? httpIndexer({ url: env.INDEXER_URL, token: env.INDEXER_TOKEN }) : null

/** The marketplace program when trading is enabled, otherwise null. */
export const tradingProgram = (env: LiveEnv): string | null =>
  env.MARKETPLACE_ENABLED === "true" && env.INDEXER_URL && env.MARKETPLACE_PROGRAM_ID
    ? env.MARKETPLACE_PROGRAM_ID
    : null
