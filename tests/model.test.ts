import { describe, expect, test } from "bun:test"

import { Keypair, PublicKey } from "@solana/web3.js"

import { coins, coinOf, serialOf } from "../src/catalog.ts"
import config from "../src/contracts/clusters.json"
import {
  INVENTORY_SIZE,
  decodeInventory,
  drawInstruction,
  inventoryAddress,
} from "../src/contracts/gacha.ts"
import {
  classifyError,
  drawsOf,
  failureReason,
  resultFromReturnData,
  summarize,
} from "../src/model.ts"

const programId = new PublicKey(config.testnet.programId)
const alice = Keypair.generate().publicKey
const bob = Keypair.generate().publicKey

function account(assigned: [number, PublicKey][]) {
  const data = Buffer.alloc(2 + INVENTORY_SIZE * 33)
  data[0] = 1
  data[1] = assigned.length
  assigned.forEach(([coin, owner], i) => {
    data[2 + (coin - 1) * 33] = i + 1
    owner.toBuffer().copy(data, 3 + (coin - 1) * 33)
  })
  return { owner: programId, data }
}

describe("catalog", () => {
  test("design ranges cover every contract coin number exactly once", () => {
    const numbers = coins.flatMap((c) =>
      Array.from({ length: c.last - c.first + 1 }, (_, i) => c.first + i),
    )
    expect(numbers).toEqual(Array.from({ length: INVENTORY_SIZE }, (_, i) => i + 1))
    expect(coinOf(12)?.id).toBe("aureus")
    expect(serialOf(7)).toBe("LUS-DEMO-007")
  })
  test("both clusters use the contracts gacha program", () => {
    for (const name of ["testnet", "devnet"] as const)
      expect(config[name].programId).toBe("Ev13SDWjUPnW6auwHV6GNmkm5EmyyE1Te47ovYyF65qg")
  })
})

describe("summarize", () => {
  test("counts remaining overall and per design, newest draw first", () => {
    const view = summarize(
      decodeInventory(
        programId,
        account([
          [3, alice],
          [15, bob],
          [4, alice],
        ]),
      ),
    )
    expect(view).toMatchObject({ count: 3, remaining: 29, soldOut: false })
    expect(view.lineup.map((l) => [l.coin.id, l.remaining, l.total])).toEqual([
      ["owl", 9, 11],
      ["aureus", 10, 11],
      ["kanei", 10, 10],
    ])
    expect(view.draws.map((d) => d.draw)).toEqual([3, 2, 1])
    expect(drawsOf(view, alice.toBase58()).map((d) => d.serial)).toEqual([
      "LUS-DEMO-004",
      "LUS-DEMO-003",
    ])
  })
  test("reports sold out when every coin is assigned", () => {
    const view = summarize(
      decodeInventory(programId, account(Array.from({ length: 32 }, (_, i) => [i + 1, bob]))),
    )
    expect(view.soldOut).toBe(true)
    expect(view.lineup.every((l) => l.remaining === 0)).toBe(true)
  })
})

describe("draw transaction", () => {
  test("carries the expected count so a stale or replayed draw cannot assign twice", () => {
    const ix = drawInstruction(programId, alice, 5)
    expect([...ix.data]).toEqual([11, 5])
    expect(ix.keys[0]).toMatchObject({ isSigner: true })
    expect(ix.keys[1].pubkey.equals(inventoryAddress(programId))).toBe(true)
    expect(() => drawInstruction(programId, alice, 32)).toThrow()
  })
})

describe("results and failures", () => {
  test("reads [draw, coin] from return data of the gacha program only", () => {
    const data = [Buffer.from([4, 17]).toString("base64"), "base64"]
    expect(
      resultFromReturnData(programId.toBase58(), { programId: programId.toBase58(), data }),
    ).toEqual({ draw: 4, coin: 17 })
    expect(
      resultFromReturnData(programId.toBase58(), { programId: alice.toBase58(), data }),
    ).toBeNull()
    expect(resultFromReturnData(programId.toBase58(), null)).toBeNull()
  })
  test("classifies a failed draw from the inventory read afterwards", () => {
    expect(failureReason({ count: 31 }, { count: 32, remaining: 0 })).toBe("soldout")
    expect(failureReason({ count: 5 }, { count: 6, remaining: 26 })).toBe("stale")
    expect(failureReason({ count: 5 }, { count: 5, remaining: 27 })).toBe("failed")
    expect(
      classifyError(
        new Error("Attempt to debit an account but found no record of a prior credit."),
      ),
    ).toBe("noFunds")
    expect(
      classifyError(Object.assign(new Error("User rejected the request."), { code: 4001 })),
    ).toBe("rejected")
    expect(classifyError(new Error("custom program error: 0x1"))).toBeNull()
  })
})
