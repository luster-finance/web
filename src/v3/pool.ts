import type { Pool } from "../gacha/purchase-view"
import { SIZE } from "../inventory/v3"
import type { IndexStatus } from "./types"

/** While the coins are being registered, an empty pool is one that has not opened, not one that has sold out. */
const isFilling = ({ pool }: IndexStatus) => !!pool && pool.seeded < SIZE

/** The coins that can be drawn. Null when the index cannot tell. */
export const availableIn = (index: IndexStatus | undefined): ReadonlySet<number> | null =>
  index?.indexedAt && index.pool && !isFilling(index) ? new Set(index.pool.availableSerials) : null

/** What the index alone can say about a draw. Without an answer the draw is offered: a press asks the chain. */
export function indexedPool(
  index: IndexStatus | undefined,
): Extract<Pool, "open" | "soldOut" | "notOpen"> {
  if (index && isFilling(index)) return "notOpen"
  return availableIn(index)?.size === 0 ? "soldOut" : "open"
}
