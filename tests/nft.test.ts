import { describe, expect, test } from "bun:test"

import { Keypair } from "@solana/web3.js"

import { drawAddresses, programId } from "../src/contracts/coin-nft.ts"
import {
  availableSerials,
  checkDraw,
  classifyNftError,
  ensureIntent,
  fromHex,
  isSoldOutStatus,
  summarizeNft,
  toHex,
} from "../src/nft.ts"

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
  test("the receipt and NFT addresses depend on the wallet and the request ID", () => {
    const id = fromHex("00".repeat(16)),
      other = fromHex("01".repeat(16))
    expect(drawAddresses(alice, id).asset.equals(drawAddresses(alice, id).asset)).toBe(true)
    expect(drawAddresses(alice, id).receipt.equals(drawAddresses(alice, other).receipt)).toBe(false)
    expect(drawAddresses(alice, id).receipt.equals(drawAddresses(bob, id).receipt)).toBe(false)
    expect(programId.toBase58()).toBe("8CtYxApngpo6GBYEQKibzMZg98wnUBNkS4sMqU5TGvh2")
  })
})

describe("inventory", () => {
  test("the bitmask lists the serials still available and groups them by design", () => {
    expect(availableSerials(0xffffffff)).toHaveLength(32)
    const mask = (0xffffffff & ~(1 << 0) & ~(1 << 11) & ~(1 << 31)) >>> 0
    expect(availableSerials(mask)).not.toContain(1)
    const view = summarizeNft({ remaining: 29, total: 32 }, mask)
    expect(view.lineup.map((l) => l.remaining)).toEqual([10, 10, 9])
    expect(view.soldOut).toBe(false)
    expect(summarizeNft({ remaining: 0, total: 32 }, 0).soldOut).toBe(true)
  })
})

describe("draw verification", () => {
  const id = fromHex("ab".repeat(16))
  const { asset } = drawAddresses(alice, id)
  const drawn = {
    recipient: alice.toBase58(),
    owner: alice.toBase58(),
    asset: asset.toBase58(),
    serial: 12,
    name: "Luster Demo Coin V2 #12",
    metadata: {
      attributes: [
        { trait_type: "Series", value: "Demo V2" },
        { trait_type: "Serial", value: 12 },
      ],
    },
  }
  const view = summarizeNft({ remaining: 31, total: 32 }, (0xffffffff & ~(1 << 11)) >>> 0)
  test("accepts the NFT minted for this wallet and request", () => {
    const ok = checkDraw(drawn, { recipient: alice.toBase58(), asset: asset.toBase58(), view })
    expect(ok.design?.id).toBe("aureus")
    expect(ok.transferred).toBe(false)
  })
  test("reports a transfer when the current owner differs from the original recipient", () => {
    expect(
      checkDraw(
        { ...drawn, owner: bob.toBase58() },
        { recipient: alice.toBase58(), asset: asset.toBase58(), view },
      ).transferred,
    ).toBe(true)
  })
  test("rejects another wallet, another asset, a serial still in stock or another series", () => {
    const expected = { recipient: alice.toBase58(), asset: asset.toBase58(), view }
    expect(() => checkDraw(drawn, { ...expected, recipient: bob.toBase58() })).toThrow(
      "original recipient",
    )
    expect(() => checkDraw(drawn, { ...expected, asset: bob.toBase58() })).toThrow("asset address")
    expect(() =>
      checkDraw(drawn, {
        ...expected,
        view: summarizeNft({ remaining: 32, total: 32 }, 0xffffffff),
      }),
    ).toThrow("inventory")
    expect(() => checkDraw({ ...drawn, metadata: { attributes: [] } }, expected)).toThrow("series")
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
    expect(isSoldOutStatus({ InstructionError: [0, { Custom: 6000 }] })).toBe(true)
    expect(isSoldOutStatus({ InstructionError: [0, { Custom: 0 }] })).toBe(false)
  })
})
