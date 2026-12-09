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
  soldout: "在庫がなくなり、完売しました。抽選は行われず、手数料以外の支払いはありません。",
  stale:
    "ほかの方が先に引いたため、この抽選は取り消されました。残数を更新したので、引くかどうかもう一度選んでください。",
  failed: "抽選を完了できませんでした。残数を更新しました。もう一度お試しください。",
  noFunds:
    "ネットワーク手数料に使うテストSOLがウォレットにありません。テストSOLを受け取ってから、もう一度お試しください。",
  rejected: "ウォレットで署名がキャンセルされました。抽選は行われていません。",
  expired: "署名の有効期限が切れたため、この抽選は行われませんでした。もう一度引けます。",
}

export function classifyError(value: unknown) {
  const error = errorDetails(value)
  const text = [error.message, ...error.logs].join("\n")
  if (/prior credit|insufficient (funds|lamports)/i.test(text)) return "noFunds"
  if (/reject|denied|cancel/i.test(text) || error?.code === 4001) return "rejected"
  return null
}
