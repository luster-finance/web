/**
 * Sizes in bytes of the accounts a purchase opens and the buyer pays rent for: the ticket and its proof record.
 * tests/purchase-chain.test.ts compares them with the program's IDL.
 */
export const purchaseAccounts = { ticket: 381, record: 473 }
/** The network adds this to the size of every account it charges rent for. */
const ACCOUNT_OVERHEAD = 128
/** The buyer's signature, and the quote signature the network verifies in the same transaction. */
const SIGNATURES = 2
const LAMPORTS_PER_SIGNATURE = 5_000

/** Lamports a purchase costs besides its price, at the chain's current rent. Loads no Solana library. */
export async function readNetworkCost(rpc: string, signal?: AbortSignal) {
  const { ticket, record } = purchaseAccounts
  const response = await fetch(rpc, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "getMinimumBalanceForRentExemption",
      // Rent is linear in the size, so one account of this size costs what the two cost together.
      params: [ticket + record + ACCOUNT_OVERHEAD],
    }),
    signal,
  })
  const { result }: { result?: unknown } = await response.json()
  if (!response.ok || !Number.isSafeInteger(result) || Number(result) <= 0)
    throw new Error("The chain did not report its rent")
  return Number(result) + SIGNATURES * LAMPORTS_PER_SIGNATURE
}
