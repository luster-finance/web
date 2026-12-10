import { afterEach, beforeEach, expect, test } from "bun:test"

import type { SignatureStatus } from "@solana/web3.js"

import { checkPrevious, ExpiredSubmission, PendingTrade } from "../src/solana/send.ts"

const key = "local-order"
const record = JSON.stringify({ signature: "signed-offer", lastValidBlockHeight: 41 })
const saved = new Map<string, string>()
const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
beforeEach(() => {
  saved.set(key, record)
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (id: string) => saved.get(id) ?? null,
      removeItem: (id: string) => saved.delete(id),
    },
  })
})
afterEach(() => {
  saved.clear()
  if (original) Object.defineProperty(globalThis, "localStorage", original)
  else Reflect.deleteProperty(globalThis, "localStorage")
})

function expired(history: () => Promise<SignatureStatus | null>) {
  return {
    async getBlockHeight() {
      return 42
    },
    async getSignatureStatuses(
      signatures: string[],
      options?: { searchTransactionHistory: boolean },
    ) {
      expect(signatures).toEqual(["signed-offer"])
      return {
        context: { slot: 42 },
        value: [options?.searchTransactionHistory ? await history() : null],
      }
    },
  }
}

test("a previously submitted offer found in history after expiry is confirmed without a second signature", async () => {
  const rpc = expired(async () => ({
    confirmationStatus: "confirmed",
    confirmations: 1,
    slot: 39,
    err: null,
  }))
  expect(await checkPrevious(rpc, key).catch((error: unknown) => error)).toMatchObject({
    signature: "signed-offer",
    confirmed: true,
  })
  expect(saved.has(key)).toBe(false)
})

test("an unavailable history preserves the same signature until a definitive history result", async () => {
  const offline = expired(async () => {
    throw new Error("RPC unavailable")
  })
  expect(await checkPrevious(offline, key).catch((error: unknown) => error)).toBeInstanceOf(
    PendingTrade,
  )
  expect(saved.get(key)).toBe(record)
  expect(
    await checkPrevious(
      expired(async () => null),
      key,
    ).catch((error: unknown) => error),
  ).toBeInstanceOf(ExpiredSubmission)
  expect(saved.has(key)).toBe(false)
})
