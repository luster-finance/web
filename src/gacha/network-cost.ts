import { fetchRpc, RpcRateLimit } from "./purchase-rpc"

/**
 * Sizes in bytes of the accounts a purchase opens and the buyer pays rent for: the ticket and its proof record.
 * tests/purchase-chain.test.ts compares them with the program's IDL.
 */
export const purchaseAccounts = { ticket: 381, record: 505 }
/** The network adds this to the size of every account it charges rent for. */
const ACCOUNT_OVERHEAD = 128
/** The buyer's signature, and the quote signature the network verifies in the same transaction. */
const SIGNATURES = 2
const LAMPORTS_PER_SIGNATURE = 5_000
export const DRAW_COMPUTE_UNIT_PRICE_MICROLAMPORTS = 1
/** The network caps the transaction at 1.4 million compute units and rounds the fee up. */
const PRIORITY_FEE_LAMPORTS = Math.ceil(
  (1_400_000 * DRAW_COMPUTE_UNIT_PRICE_MICROLAMPORTS) / 1_000_000,
)

export type NetworkCost = {
  /** Lamports a purchase costs besides its price. */
  cost: number
  /** Lamports the network makes a wallet keep unless it is emptied. A purchase that would leave less fails. */
  reserve: number
}

/** A purchase retries it like any other RPC limit. A screen waits until `retryAt`. */
export class NetworkCostRateLimit extends RpcRateLimit {
  readonly retryAt: number

  constructor(retryAfter: string | null) {
    super(retryAfter)
    const now = Date.now()
    const until =
      retryAfter && /^\d+$/.test(retryAfter)
        ? now + Number(retryAfter) * 1_000
        : Date.parse(retryAfter ?? "")
    this.retryAt = Math.max(now + 30_000, Number.isFinite(until) ? until : 0)
  }
}

/** Both at the chain's current rent. Loads no Solana library. */
export async function readNetworkCost(rpc: string, signal?: AbortSignal): Promise<NetworkCost> {
  const { ticket, record } = purchaseAccounts
  // Rent is linear in the size, so one account of this size costs what the two cost together.
  const size = ticket + record + ACCOUNT_OVERHEAD
  const response = await fetchRpc(rpc, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "getMinimumBalanceForRentExemption",
      params: [size],
    }),
    signal,
  }).catch((error: unknown) => {
    throw error instanceof RpcRateLimit ? new NetworkCostRateLimit(error.retryAfter) : error
  })
  const { result }: { result?: unknown } = await response.json()
  if (!response.ok || !Number.isSafeInteger(result) || Number(result) <= 0)
    throw new Error("The chain did not report its rent")
  const rent = Number(result)
  return {
    cost: rent + SIGNATURES * LAMPORTS_PER_SIGNATURE + PRIORITY_FEE_LAMPORTS,
    // A wallet holds no data, so its rent is the overhead alone.
    reserve: Math.ceil((rent * ACCOUNT_OVERHEAD) / (size + ACCOUNT_OVERHEAD)),
  }
}
