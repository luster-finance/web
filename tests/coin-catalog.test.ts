import { expect, test } from "bun:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { Key, MPL_CORE_PROGRAM_ID } from "@metaplex-foundation/mpl-core"
import { PublicKey } from "@solana/web3.js"

import { checkCoinCatalog, prepareRelease, verifyPublication } from "../scripts/coin-catalog"
import { sha256, validateMedia } from "../scripts/coin-media"
import {
  catalogPath,
  demoCollection,
  genesisHashes,
  imagePath,
  parseRelease,
} from "../src/inventory/physical"
import {
  correctedMedia,
  syntheticAsset,
  syntheticCollection,
  syntheticMedia,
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

async function withPreparation(
  run: (work: {
    root: string
    prepare: (changes?: Record<string, unknown>) => Promise<void>
    release: () => ReturnType<typeof parseRelease>
    pathInPublic: (path: string) => string
  }) => Promise<void>,
) {
  const root = mkdtempSync(join(tmpdir(), "coin-catalog-test-"))
  try {
    const pathInPublic = (path: string) => join(root, "public", path)
    const destination = pathInPublic(catalogPath)
    const { catalog, images } = syntheticRelease(origin)
    const [coin] = catalog.records
    for (const [path, bytes] of images) {
      const file = pathInPublic(path)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, bytes)
    }
    mkdirSync(dirname(destination), { recursive: true })
    writeFileSync(destination, JSON.stringify(catalog))
    const input = join(root, "coin.json")
    writeFileSync(join(root, "front.webp"), syntheticMedia.full)
    writeFileSync(join(root, "new-front.webp"), correctedMedia.front)
    const rpc = {
      getGenesisHash: () => Promise.resolve(genesisHashes.mainnet),
      getMultipleAccountsInfoAndContext: () =>
        Promise.resolve({
          context: { slot: 42 },
          value: [
            assetAccount(coin.collection, `${origin}/metadata/${coin.asset}`),
            account(Buffer.from([Key.CollectionV1])),
          ],
        }),
    }
    const prepare = (changes: Record<string, unknown> = {}) => {
      writeFileSync(
        input,
        JSON.stringify({
          kind: coin.kind,
          itemId: coin.itemId,
          asset: coin.asset,
          collection: coin.collection,
          name: coin.name,
          description: coin.description,
          attributes: coin.attributes,
          frontFile: "front.webp",
          ...changes,
        }),
      )
      return prepareRelease(input, rpc, root)
    }
    await run({
      root,
      prepare,
      release: () => parseRelease(JSON.parse(readFileSync(destination, "utf8"))),
      pathInPublic,
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const prepareTest = test.skipIf(!Bun.env.CI && !Bun.which("magick"))

prepareTest("text corrections preserve the published back unless explicitly removed", async () => {
  await withPreparation(async ({ prepare, release, pathInPublic }) => {
    const readCoin = () => {
      const coin = release().records.find((record) => record.asset === syntheticAsset)
      assert.ok(coin)
      return coin
    }
    const prior = readCoin().back
    assert.ok(prior)
    await prepare({ description: "Corrected fixture description" })
    expect(readCoin().description).toBe("Corrected fixture description")
    expect(readCoin().back).toEqual(prior)
    await prepare({ backFile: null })
    expect(readCoin().back).toBeUndefined()
    expect(release().retainedMedia).toContain(prior.full)
    expect(readFileSync(pathInPublic(imagePath("mainnet", prior.full)))).toEqual(
      syntheticMedia.back,
    )
  })
})

prepareTest(
  "interrupted preparation protects the published row and can repair incomplete media",
  async () => {
    await withPreparation(async ({ root, prepare, release, pathInPublic }) => {
      const lock = join(root, ".coin-catalog-prepare")
      mkdirSync(lock)
      writeFileSync(join(lock, "pid"), String(process.pid))
      writeFileSync(join(lock, "next"), "partial unpublished bytes")
      const before = release()
      await assert.rejects(
        prepare({ frontFile: "new-front.webp" }),
        /.coin-catalog-prepare.*still running/,
      )
      expect(existsSync(lock)).toBe(true)
      expect(release()).toEqual(before)
      rmSync(lock, { recursive: true })

      const hash = sha256(correctedMedia.front)
      const file = pathInPublic(imagePath("mainnet", hash))
      writeFileSync(file, "partial image")
      await prepare({ frontFile: "new-front.webp" })
      const current = release().records.find((record) => record.asset === syntheticAsset)
      expect(current?.front.full).toBe(hash)
      expect(readFileSync(file)).toEqual(correctedMedia.front)
      writeFileSync(file, "corrupt referenced bytes")
      await prepare({ frontFile: "new-front.webp" })
      expect(readFileSync(file)).toEqual(correctedMedia.front)
      expect(existsSync(lock)).toBe(false)
    })
  },
)
