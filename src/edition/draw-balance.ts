import { clusters } from "../clusters"
import { drawPrice } from "../gacha/draw-price"
import { MAX_PRIORITY_FEE_LAMPORTS, readNetworkCost, type NetworkCost } from "../gacha/network-cost"
import { ReadCache, SHARED_READ_MS } from "../read-cache"

const reads = new ReadCache<NetworkCost>(60_000)
/** The rent moves rarely, so screens share one answer. A purchase asks for its own. */
export const networkCost = (reuse = true) => {
  const { rpc } = clusters.devnet
  return reads.read(rpc, () => readNetworkCost(rpc, AbortSignal.timeout(SHARED_READ_MS)), reuse)
}

/**
 * Lamports a wallet needs for one draw, including room for an optional priority fee. Rounded up to two digits.
 */
export function balanceForDraw(price: number, { cost, reserve }: NetworkCost) {
  const exact = price + cost + reserve + MAX_PRIORITY_FEE_LAMPORTS
  const unit = 10 ** Math.max(0, String(exact).length - 2)
  return Math.ceil(exact / unit) * unit
}

/** The same at the price on the page. Rejects when it cannot be known. */
export async function readBalanceForDraw() {
  const price = drawPrice()
  if (price === null) throw new Error("No price is set")
  return balanceForDraw(price, await networkCost())
}
