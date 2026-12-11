import { expect, test } from "bun:test"

import {
  activityEvents,
  activityPrice,
  type ActivityTrade,
} from "../src/edition/coin-activity-data"
import type { Detail, Transfer } from "../src/v3/types"

const asset = "h5XhTFoJ62YLAJXJfB8JguAnwB1Lx7cD1chkwFPCAu7"
const pool = "EUr22n9XtnfKPqJoZCQNj4W1fLQ3TEY5QHpWQ3t9svsr"
const buyer = "6Nu5E334iPYtXNPdWnLeXJxD5fztTKn3gZc5Ps3bcURR"
const signature =
  "3NdRmTsz4cr8WueG7mhc1p7fy32YWsHENMgVwrbe8QE8aqrHVUkXgufW78nUvL8km9ST5SechCLY9VUqsXReeAAW"
function detail(history: Transfer[]): Detail {
  return {
    asset: { serial: 52, id: asset, minted: true },
    pool,
    index: {
      indexedAt: 1,
      indexedSlot: 5,
      ageMs: 0,
      backlog: 0,
      scanning: false,
      historyError: null,
      lastError: null,
      lastErrorAt: null,
      running: false,
      pool: null,
    },
    history,
  }
}
const mint: Transfer = { slot: 1, kind: "create", from: null, to: pool, blockTime: 100, signature }
const transfer: Transfer = {
  slot: 5,
  kind: "transfer",
  from: pool,
  to: buyer,
  blockTime: 500,
  signature,
}
const listing = {
  id: "asking",
  asset,
  kind: "listed",
  slot: 3,
  time: 300,
  signature,
  seller: pool,
  price: { amount: "1.25", currency: "SOL" },
} satisfies ActivityTrade
const sale = {
  id: "purchase",
  asset,
  kind: "sold",
  slot: 4,
  time: null,
  signature,
  seller: null,
  buyer,
  price: null,
} satisfies ActivityTrade

test("scopes activity to the NFT, retains distinct operations and sorts records in chain order", () => {
  const other = { ...sale, id: "another-nft", asset: buyer }
  const reverse = { ...transfer, from: buyer, to: pool }
  const trades = [sale, listing, sale, other]
  const events = activityEvents({
    serial: 52,
    detail: detail([mint, transfer, mint, reverse]),
    trades,
  })
  expect(events?.map(({ kind, from, to }) => [kind, from, to])).toEqual([
    ["transfer", buyer, pool],
    ["transfer", pool, buyer],
    ["sale", null, buyer],
    ["listing", pool, null],
    ["mint", null, pool],
  ])
  expect(activityEvents({ serial: 52, detail: detail([reverse, transfer, mint]), trades })).toEqual(
    events,
  )
  expect(activityEvents({ serial: 53, detail: detail([mint]), trades })).toBeNull()
  expect(events?.find(({ kind }) => kind === "sale")).toMatchObject({ price: null, time: null })
})

test("a recorded asking price and draw transfer never become a sale", () => {
  const events = activityEvents({ serial: 52, detail: detail([transfer]), trades: [listing] })
  expect(events?.map(({ kind, price }) => [kind, price])).toEqual([
    ["transfer", null],
    ["listing", { amount: "1.25", currency: "SOL" }],
  ])
})

test("formats numeric prices exactly and preserves unavailable values", () => {
  expect(activityPrice(null, "en")).toBeNull()
  expect(activityPrice({ amount: "12 SOL", currency: "SOL" }, "ja")).toBeNull()
  expect(activityPrice({ amount: "0.000000001", currency: "SOL" }, "en")).toBe("0.000000001 SOL")
  expect(activityPrice({ amount: "9007199254740993.2500", currency: "USDC" }, "ja")).toBe(
    "9,007,199,254,740,993.25 USDC",
  )
})
