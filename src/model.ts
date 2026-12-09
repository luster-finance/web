import { coins, coinOf, serialOf } from "./catalog.ts"
import { INVENTORY_SIZE, type decodeInventory } from "./contracts/gacha.ts"
import { errorDetails } from "./errors"

// Turns the decoded on-chain inventory into what the page shows. Pure, so it is unit tested.
export function summarize(inventory: ReturnType<typeof decodeInventory>) {
  const won = new Set(inventory.assignments.map((item) => item.coin))
  const draws = inventory.assignments
    .map((item) => ({ ...item, serial: serialOf(item.coin), design: coinOf(item.coin) }))
    .sort((a, b) => b.draw - a.draw)
  return {
    count: inventory.count,
    remaining: inventory.remaining,
    total: INVENTORY_SIZE,
    soldOut: inventory.remaining === 0,
    lineup: coins.map((coin) => {
      const total = coin.last - coin.first + 1
      let left = 0
      for (let n = coin.first; n <= coin.last; n++) if (!won.has(n)) left++
      return { coin, total, remaining: left }
    }),
    draws,
  }
}

export const drawsOf = (view: ReturnType<typeof summarize>, address: string) =>
  view.draws.filter((item) => item.recipient === address)

// Return data is [draw number, coin number], both 1-based.
export function resultFromReturnData(
  programId: string,
  returnData?: { programId: string; data: string[] } | null,
) {
  if (!returnData || returnData.programId !== programId) return null
  const bytes = Uint8Array.from(atob(returnData.data[0]), (c) => c.charCodeAt(0))
  if (bytes.length !== 2 || !bytes[0] || bytes[1] < 1 || bytes[1] > INVENTORY_SIZE) return null
  return { draw: bytes[0], coin: bytes[1] }
}

// Why a draw did not land, judged from the inventory read after the failure.
export function failureReason(
  before: { count: number },
  after: { count: number; remaining: number },
) {
  if (after.remaining === 0) return "soldout"
  if (after.count !== before.count) return "stale"
  return "failed"
}

export const messages = {
  soldout:
    "The stock is gone: sold out. No draw happened and nothing was charged beyond the network fee.",
  stale:
    "Someone drew first, so this draw was cancelled. The count is updated; choose again whether to draw.",
  failed: "The draw could not finish. The count is updated. Please try again.",
  noFunds: "Your wallet has no test SOL for the network fee. Get some test SOL, then try again.",
  rejected: "You cancelled the signature in your wallet. No draw happened.",
  expired: "The signature expired, so this draw did not happen. You can draw again.",
}

export function classifyError(value: unknown) {
  const error = errorDetails(value)
  const text = [error.message, ...error.logs].join("\n")
  if (/prior credit|insufficient (funds|lamports)/i.test(text)) return "noFunds"
  if (/reject|denied|cancel/i.test(text) || error?.code === 4001) return "rejected"
  return null
}
