import { expect, test } from "bun:test"
import assert from "node:assert/strict"

import { Key, MPL_CORE_PROGRAM_ID } from "@metaplex-foundation/mpl-core"
import { PublicKey } from "@solana/web3.js"

import { checkCoinCatalog, verifyPublication } from "../scripts/coin-catalog"
import { validateMedia } from "../scripts/coin-media"
import { demoCollection, genesisHashes, parseRelease } from "../src/inventory/physical"
import {
  syntheticAsset,
  syntheticCollection,
  syntheticRelease,
  wrongCollection,
} from "./fixtures/coin-metadata/fixture"

const origin = "https://metadata.example.org"

test("release validation rejects duplicates, demo collections and cross-environment origin", () => {
  const { catalog } = syntheticRelease(origin)
  const [coin, other] = catalog.records
  expect(() => parseRelease({ ...catalog, records: [coin, coin] })).toThrow("Duplicate")
  expect(() =>
    parseRelease({ ...catalog, records: [coin, { ...other, itemId: coin.itemId }] }),
  ).toThrow("Duplicate")
  expect(() => parseRelease({ ...catalog, collections: [demoCollection] })).toThrow(
    "demo collection",
  )
  expect(() => parseRelease({ ...catalog, origin: "https://testnet.luster.finance" })).toThrow(
    "catalog origin",
  )
  expect(() => parseRelease({ ...catalog, records: [{ ...coin, owner: "private" }] })).toThrow()
  expect(() => parseRelease({ ...catalog, records: [{ ...coin, name: "   " }] })).toThrow()
  expect(checkCoinCatalog().records.some((record) => record.itemId === coin.itemId)).toBe(false)
})

test("release validation rejects missing or substituted media bytes", () => {
  const { catalog, images } = syntheticRelease(origin)
  const load = (path: string) => {
    const image = images.get(path)
    if (!image) throw new Error("Missing media")
    return image
  }
  expect(() => validateMedia(catalog, load)).not.toThrow()
  const first = images.keys().next().value
  if (!first) throw new Error("Missing fixture")
  const original = load(first)
  images.delete(first)
  expect(() => validateMedia(catalog, load)).toThrow("Missing media")
  images.set(first, Buffer.concat([original, Buffer.from("extra")]))
  expect(() => validateMedia(catalog, load)).toThrow("SHA-256 mismatch")
})

function account(data: Buffer) {
  return { data, owner: new PublicKey(MPL_CORE_PROGRAM_ID), executable: false, lamports: 1 }
}

function assetAccount(collection: string, uri: string) {
  const value = Buffer.from(uri)
  const length = Buffer.alloc(4)
  length.writeUInt32LE(value.length)
  return account(
    Buffer.concat([
      Buffer.from([Key.AssetV1]),
      Buffer.alloc(32),
      Buffer.from([2]),
      new PublicKey(collection).toBuffer(),
      Buffer.alloc(4),
      length,
      value,
    ]),
  )
}

test("publication rechecks cluster, Core collection and canonical URI at finalized commitment", async () => {
  const { catalog } = syntheticRelease(origin)
  const [coin] = catalog.records
  const expected = `${origin}/metadata/${syntheticAsset}`
  const rpc = (collection: string, uri: string, genesis = genesisHashes.mainnet) => ({
    getGenesisHash: () => Promise.resolve(genesis),
    getMultipleAccountsInfoAndContext: (keys: PublicKey[], commitment?: unknown) => {
      expect(keys.map((key) => key.toBase58())).toEqual([syntheticAsset, syntheticCollection])
      expect(commitment).toBe("finalized")
      return Promise.resolve({
        context: { slot: 42 },
        value: [assetAccount(collection, uri), account(Buffer.from([Key.CollectionV1]))],
      })
    },
  })
  expect(await verifyPublication(catalog, coin, rpc(syntheticCollection, expected))).toBe(42)
  await assert.rejects(
    verifyPublication(catalog, coin, rpc(wrongCollection, expected)),
    /different collection/,
  )
  await assert.rejects(
    verifyPublication(catalog, coin, rpc(syntheticCollection, expected + "/")),
    /URI/,
  )
  await assert.rejects(
    verifyPublication(catalog, coin, rpc(syntheticCollection, expected, genesisHashes.devnet)),
    /cluster/,
  )
})
