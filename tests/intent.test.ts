import { describe, expect, test } from "bun:test"

import { Keypair } from "@solana/web3.js"

import { receiptAddress } from "../src/contracts/inventory-draw.ts"
import { classifyNftError, ensureIntent, fromHex, toHex } from "../src/gacha/intent.ts"

const alice = Keypair.generate().publicKey
const bob = Keypair.generate().publicKey
const counter = () => {
  let n = 0
  return (bytes: Uint8Array) => bytes.fill(++n)
}

describe("request IDs", () => {
  test("one intent keeps its 16-byte request ID until it is cleared", () => {
    const store: Parameters<typeof ensureIntent>[0] = {},
      random = counter()
    const first = ensureIntent(store, random, 1)
    expect(first.requestId).toHaveLength(32)
    expect(fromHex(first.requestId)).toHaveLength(16)
    expect(ensureIntent(store, random, 2)).toBe(first)
    delete store.intent
    expect(ensureIntent(store, random, 3).requestId).not.toBe(first.requestId)
  })
  test("hex round-trips and rejects anything but 16 bytes", () => {
    const bytes = Uint8Array.from({ length: 16 }, (_, i) => i * 17)
    expect(fromHex(toHex(bytes))).toEqual(bytes)
    expect(() => fromHex("abcd")).toThrow(RangeError)
    expect(() => fromHex(undefined)).toThrow(RangeError)
  })
  test("receipts distinguish both wallet and request ID", () => {
    const id = fromHex("00".repeat(16))
    expect(receiptAddress(alice, id).equals(receiptAddress(alice, fromHex("01".repeat(16))))).toBe(
      false,
    )
    expect(receiptAddress(alice, id).equals(receiptAddress(bob, id))).toBe(false)
  })
})

describe("errors", () => {
  test("classifies sold out, an already-used request ID, funds and rejection", () => {
    expect(
      classifyNftError({
        message: "x",
        logs: ["Program log: AnchorError ... Error Code: SoldOut. Error Number: 6000."],
      }),
    ).toBe("soldout")
    expect(classifyNftError({ message: "custom program error: 0x1770" })).toBe("soldout")
    expect(
      classifyNftError({ message: "x", logs: ["Allocate: account Address { .. } already in use"] }),
    ).toBe("alreadyDrawn")
    expect(
      classifyNftError({
        message: "Attempt to debit an account but found no record of a prior credit.",
      }),
    ).toBe("noFunds")
    expect(classifyNftError({ code: 4001 })).toBe("rejected")
    expect(classifyNftError(new Error("timeout"))).toBe(null)
  })
})
