import type { Page } from "@playwright/test"

import { assetAddress, poolAddress } from "../src/contracts/inventory-draw"
import type { Transfer } from "../src/inventory/types"

// A successful D1 observation for tests that exercise the catalogue without an external RPC.
export function indexedCoin(page: Page, history: Transfer[] = []) {
  return page.route(/\/api\/assets\/\d+$/, (route) => {
    const serial = Number(new URL(route.request().url()).pathname.split("/").pop())
    const pool = poolAddress.toBase58()
    return route.fulfill({
      json: {
        pool,
        index: { indexedAt: Date.now(), indexedSlot: 123, ageMs: 0, pool: null },
        asset: {
          id: assetAddress(serial).toBase58(),
          serial,
          minted: true,
          inEscrow: true,
          owner: pool,
        },
        history,
      },
    })
  })
}
