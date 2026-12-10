import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"

import { appendInventoryHash, digest } from "../src/contracts/inventory-draw"
import {
  SIZE,
  asset,
  assets,
  collection,
  metadata,
  metadataPath,
  readMetadata,
} from "../src/inventory/metadata.ts"
import { requireInventoryRoot } from "../src/inventory/root"

describe("Demo Collection metadata", () => {
  test("accepts the published bytes and rejects the previously deployed pool", () => {
    const root = assets.reduce<Uint8Array>(
      (prior, { serial }) =>
        appendInventoryHash(
          prior,
          serial,
          digest(readFileSync(new URL("../public" + metadataPath(serial), import.meta.url))),
        ),
      new Uint8Array(32),
    )
    expect(() => requireInventoryRoot(root)).not.toThrow()
    expect(() =>
      requireInventoryRoot(
        Buffer.from("3dc76fcdbe5def90dd1dbc1d1b7068f9a84b5785be91ac5e11b1793e615a25b1", "hex"),
      ),
    ).toThrow("does not match")
  })
  test("100 coins with unique serials and names, and no ticker", () => {
    expect(assets).toHaveLength(100)
    expect(new Set(assets.map((a) => a.name)).size).toBe(100)
    expect(metadata(1).attributes.some((a) => a.trait_type === "Ticker")).toBe(false)
    expect(metadata(1).description).not.toMatch(/pre-minted|escrow/)
    expect(assets.map((a) => a.serial)).toEqual(Array.from({ length: 100 }, (_, i) => i + 1))
    expect(() => asset(0)).toThrow()
    expect(() => asset(101)).toThrow()
  })
  test("file names: two digits up to 99, then 100", () => {
    expect(metadataPath(1)).toBe("/inventory/01.json")
    expect(metadataPath(99)).toBe("/inventory/99.json")
    expect(metadataPath(100)).toBe("/inventory/100.json")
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
      expect(read.edition).toBe("Demo")
    }
    expect(
      JSON.parse(
        readFileSync(new URL("../public/inventory/collection.json", import.meta.url), "utf8"),
      ),
    ).toEqual(collection)
  })
  test("readMetadata reports what is missing instead of inventing it", () => {
    expect(readMetadata({ name: "x" }).missing).toContain("serial")
  })
})
