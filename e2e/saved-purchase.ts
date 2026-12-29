import type { Page } from "@playwright/test"

import { clusters } from "../src/clusters"
import {
  purchaseRecord,
  type OpenPurchase,
  type RefundedPurchase,
  type SavedPurchase,
} from "../src/gacha/purchase-record"

const receipt = "BkX7XsGjo89w4eD96Vc3d3RCJDKB3NLxkWdYA5soHea4"
export const savedPurchase = (
  buyer: string,
  change: Partial<SavedPurchase> = {},
): SavedPurchase => ({
  serial: 10,
  poolBefore: 100,
  buyer,
  ticket: receipt,
  blockValue: "8xKqW2nVdR5tYbJ7mPcLs9fHgA4eUzQxN6oTi1Bk3fPz",
  slot: 531_163_500,
  at: Date.UTC(2026, 10, 20, 10, 30),
  signature:
    "4B8vkiu3g62368eu8fcqjbUrf2jKQqazM1rqkREdPqP6sewQDfwxvT6WCkHwsexGdrhL4VT5tMmyirWFCUCui1wA",
  check: { kind: "matched" },
  ...change,
})

export const purchaseKey = (buyer: string) =>
  purchaseRecord(
    { getItem: () => null, setItem() {} },
    { program: clusters.devnet.programId, buyer },
  ).key

/** Puts finished purchases into the browser before the page loads, as an earlier visit would have. */
export async function savePurchases(
  page: Page,
  buyer: string,
  results: SavedPurchase[],
  refunds: RefundedPurchase[] = [],
  open?: OpenPurchase,
) {
  await page.addInitScript(
    ([key, value]) => localStorage.setItem(key!, value!),
    [purchaseKey(buyer), JSON.stringify({ open, results, refunds })],
  )
}
