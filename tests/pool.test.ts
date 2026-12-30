import { expect, test } from "bun:test"

import { availableIn, indexedPool } from "../src/v3/pool"
import type { IndexStatus } from "../src/v3/types"

const index = (seeded: number, availableSerials: number[], indexedAt: number | null = 1) =>
  ({ indexedAt, pool: { seeded, pending: 0, availableSerials } }) as IndexStatus

test("an empty pool has sold out only once all its coins were registered", () => {
  expect(indexedPool(index(100, []))).toBe("soldOut")
  expect(indexedPool(index(100, [7]))).toBe("open")
  // From the pool's creation until the last coin, the chain refuses a draw as not open.
  for (const available of [[], [1, 2, 3]]) {
    expect(indexedPool(index(available.length, available))).toBe("notOpen")
    expect(availableIn(index(available.length, available))).toBeNull()
  }
})

test("a pool nobody has read yet is not sold out", () => {
  expect(indexedPool(undefined)).toBe("open")
  expect(indexedPool({ indexedAt: null, pool: null } as IndexStatus)).toBe("open")
  expect(availableIn(undefined)).toBeNull()
  expect(availableIn(index(100, [], null))).toBeNull()
  expect([...availableIn(index(100, [7, 29]))!]).toEqual([7, 29])
})
