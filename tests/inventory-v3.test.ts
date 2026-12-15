import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"

import {
  SIZE,
  asset,
  assets,
  coinDisplayName,
  collection,
  metadata,
  metadataPath,
  readMetadata,
} from "../src/inventory/v3.ts"

describe("Edition V3 metadata", () => {
  test("100 coins with unique serials and names, and no ticker", () => {
    expect(assets).toHaveLength(100)
    expect(new Set(assets.map((a) => a.name)).size).toBe(100)
    expect(new Set(assets.map(coinDisplayName)).size).toBe(100)
    expect(metadata(1).attributes.some((a) => a.trait_type === "Ticker")).toBe(false)
    expect(metadata(1).description).not.toMatch(/pre-minted|escrow/)
    expect(assets.map((a) => a.serial)).toEqual(Array.from({ length: 100 }, (_, i) => i + 1))
    expect(() => asset(0)).toThrow()
    expect(() => asset(101)).toThrow()
  })
  test("file names: two digits up to 99, then 100", () => {
    expect(metadataPath(1)).toBe("/inventory/v3/01.json")
    expect(metadataPath(99)).toBe("/inventory/v3/99.json")
    expect(metadataPath(100)).toBe("/inventory/v3/100.json")
  })
  test("every published file equals the source and carries every field", () => {
    for (let s = 1; s <= SIZE; s++) {
      const file = JSON.parse(
        readFileSync(new URL("../public" + metadataPath(s), import.meta.url), "utf8"),
      )
      expect(file).toEqual(metadata(s))
      const read = readMetadata(file)
      expect(read.missing).toEqual([])
      expect(read.serial).toBe(s)
      expect(read.edition).toBe("V3")
    }
    expect(
      JSON.parse(
        readFileSync(new URL("../public/inventory/v3/collection.json", import.meta.url), "utf8"),
      ),
    ).toEqual(collection)
  })
  test("readMetadata reports what is missing instead of inventing it", () => {
    expect(readMetadata({ name: "x" }).missing).toContain("serial")
  })
})
