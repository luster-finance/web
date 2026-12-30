import { clusters } from "../clusters"
import { drawPrice } from "../gacha/draw-price"
import { readNetworkCost, type NetworkCost } from "../gacha/network-cost"
import { ReadCache, SHARED_READ_MS } from "../read-cache"

const MAX_AGE = 60_000
const reads = new ReadCache<NetworkCost>(MAX_AGE)
const costKey = (rpc: string) => "luster:draw-cost:" + rpc

/** The last recent screen reading also survives navigation to a new document in the same tab. */
export function cachedNetworkCost(): NetworkCost | undefined {
  try {
    const value = sessionStorage.getItem(costKey(clusters.devnet.rpc))
    if (!value) return
    const { cost, reserve, expiresAt } = JSON.parse(value)
    const now = Date.now()
    if (
      Number.isSafeInteger(cost) &&
      cost > 0 &&
      Number.isSafeInteger(reserve) &&
      reserve > 0 &&
      expiresAt > now &&
      expiresAt <= now + MAX_AGE
    )
      return { cost, reserve }
  } catch {
    // Storage can be unavailable. The in-memory cache and the RPC still work.
  }
}

/** The rent moves rarely, so screens share one answer. A purchase asks for its own. */
export const networkCost = (reuse = true) => {
  const { rpc } = clusters.devnet
  const cached = reuse && cachedNetworkCost()
  if (cached) return Promise.resolve(cached)
  return reads.read(
    rpc,
    async () => {
      const value = await readNetworkCost(rpc, AbortSignal.timeout(SHARED_READ_MS))
      try {
        sessionStorage.setItem(
          costKey(rpc),
          JSON.stringify({ ...value, expiresAt: Date.now() + MAX_AGE }),
        )
      } catch {
        // A reading is still useful when storage is unavailable.
      }
      return value
    },
    reuse,
  )
}

/**
 * Lamports a wallet needs for one draw: the price, the network cost, and what it must keep. Rounded up to two
 * digits, so the amount on screen is the one that decides.
 */
export function balanceForDraw(price: number, { cost, reserve }: NetworkCost) {
  const exact = price + cost + reserve
  const unit = 10 ** Math.max(0, String(exact).length - 2)
  return Math.ceil(exact / unit) * unit
}

export function drawFunding(balance: number, price: number, cost: NetworkCost) {
  const required = balanceForDraw(price, cost)
  return balance >= required ? true : { balance, required }
}

/** The same at the price on the page. Rejects when it cannot be known. */
export async function readBalanceForDraw() {
  const price = drawPrice()
  if (price === null) throw new Error("No price is set")
  return balanceForDraw(price, await networkCost())
}
