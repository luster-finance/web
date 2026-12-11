import bs58 from "bs58"

import type { ActivityTrade } from "../../src/edition/coin-activity-data"
import type { Transfer } from "../../src/v3/types"
import { fixtureWallet, pool } from "./data"

export const activityStates = [
  ["発行のみ / Mint only", 52],
  ["5種の履歴 / All five kinds", 53],
  ["一部データなし / Missing fields", 54],
  ["あなた / You", 55],
  ["12件の履歴 / Show more", 56],
  ["履歴なし / Empty", 57],
  ["取得失敗 / Error", 58],
  ["読み込み中 / Loading", 59],
] as const

const key = (seed: number, bytes: number) => bs58.encode(new Uint8Array(bytes).fill(seed))
const first = key(11, 32)
const second = key(28, 32)

export function activityFixture(serial: number) {
  if (!activityStates.some(([, n]) => n === serial)) return null
  const asset = key(serial, 32)
  const now = Math.floor(Date.now() / 1000)
  const history: Transfer[] = []
  const reviewTrades: ActivityTrade[] = []
  const mint: Transfer = {
    signature: key(1, 64),
    kind: "create",
    slot: 1,
    blockTime: now - 86400 * 12,
    from: null,
    to: pool,
  }
  const transfer: Transfer = {
    signature: key(2, 64),
    kind: "transfer",
    slot: 2,
    blockTime: now - 86400 * 5,
    from: pool,
    to: first,
  }
  if (serial === 52 || serial === 59) history.push(mint)
  if (serial === 53) {
    history.push(mint, transfer, {
      signature: key(5, 64),
      kind: "burn",
      slot: 5,
      blockTime: now - 3600,
      from: second,
      to: null,
    })
    reviewTrades.push(
      {
        id: "listing-1",
        kind: "listed",
        asset,
        signature: key(3, 64),
        slot: 3,
        time: now - 86400 * 3,
        seller: first,
        price: { amount: "10.125", currency: "SOL" },
      },
      {
        id: "sale-1",
        kind: "sold",
        asset,
        signature: key(4, 64),
        slot: 4,
        time: now - 86400,
        seller: first,
        buyer: second,
        price: { amount: "9.875", currency: "SOL" },
      },
    )
  }
  if (serial === 54) {
    history.push(mint, { ...transfer, blockTime: null, from: null, to: null })
    reviewTrades.push({
      id: "sale-missing",
      kind: "sold",
      asset,
      signature: null,
      slot: 3,
      time: null,
      seller: null,
      buyer: null,
      price: null,
    })
  }
  if (serial === 55) history.push(mint, { ...transfer, to: fixtureWallet })
  if (serial === 56) {
    history.push(
      mint,
      ...Array.from({ length: 11 }, (_, i): Transfer => ({
        ...transfer,
        signature: key(i + 2, 64),
        slot: i + 2,
        blockTime: now - 3600 * (11 - i),
        from: i === 0 ? pool : i % 2 === 0 ? second : first,
        to: i % 2 === 0 ? first : second,
      })),
    )
  }
  return { asset, history, reviewTrades }
}
