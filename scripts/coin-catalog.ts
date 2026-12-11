import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { Key, MPL_CORE_PROGRAM_ID } from "@metaplex-foundation/mpl-core"
import { Connection, PublicKey } from "@solana/web3.js"

import {
  catalogPath,
  genesisHashes,
  imagePath,
  maxCatalogBytes,
  maxMediaBytes,
  mediaHashes,
  parseRelease,
  publishInputSchema,
  type CatalogRelease,
  type PhysicalInput,
  type PhysicalRecord,
} from "../src/inventory/physical.ts"
import { decodeAsset } from "../worker/inventory/decode.ts"
import { inspectWebp, readMedia, sha256, validateMedia } from "./coin-media.ts"

const publicRoot = fileURLToPath(new URL("../public/", import.meta.url))
const localPath = (path: string) => resolve(publicRoot, "." + path)
const manifestFile = fileURLToPath(new URL("../docs/inventory-metadata.csv", import.meta.url))
const demoAssets = new Set(
  readFileSync(manifestFile, "utf8")
    .trim()
    .split("\n")
    .slice(1)
    .map((row) => row.split(",")[1]),
)

function validateCatalog(
  catalog: CatalogRelease,
  load: (path: string) => Buffer = (path) => readMedia(localPath(path)),
) {
  if (!catalog.origin.startsWith("https://")) throw new Error("Release origin must use HTTPS")
  if (catalog.records.some((coin) => demoAssets.has(coin.asset)))
    throw new Error("Published demo assets cannot be physical coins")
  validateMedia(catalog, load)
}

export function checkCoinCatalog() {
  const bytes = readFileSync(localPath(catalogPath))
  if (bytes.length > maxCatalogBytes) throw new Error("Coin catalog exceeds 1 MiB")
  const input: unknown = JSON.parse(bytes.toString("utf8"))
  const catalog = parseRelease(input)
  validateCatalog(catalog)
  return catalog
}

export async function verifyPublication(
  catalog: CatalogRelease,
  coin: Pick<PhysicalInput, "asset" | "collection">,
  rpc: Pick<Connection, "getGenesisHash" | "getMultipleAccountsInfoAndContext">,
) {
  if (!catalog.collections.includes(coin.collection) || demoAssets.has(coin.asset))
    throw new Error("Asset must belong to an approved physical Core collection")
  if ((await rpc.getGenesisHash()) !== genesisHashes[catalog.network])
    throw new Error("RPC cluster does not match the release")
  const {
    context,
    value: [asset, collection],
  } = await rpc.getMultipleAccountsInfoAndContext(
    [new PublicKey(coin.asset), new PublicKey(coin.collection)],
    "finalized",
  )
  if (
    collection?.owner.toBase58() !== MPL_CORE_PROGRAM_ID ||
    collection.data[0] !== Key.CollectionV1
  )
    throw new Error("Expected a finalized Metaplex Core CollectionV1 account")
  if (asset?.owner.toBase58() !== MPL_CORE_PROGRAM_ID || asset.data[0] !== Key.AssetV1)
    throw new Error("Expected a finalized Metaplex Core AssetV1 account")
  const { authority, uri } = decodeAsset(asset.data)
  if (authority.type !== "collection" || authority.address !== coin.collection)
    throw new Error("Finalized Core asset belongs to a different collection")
  if (uri !== `${catalog.origin}/metadata/${coin.asset}`)
    throw new Error("Finalized Core asset URI does not match the catalog")
  return context.slot
}

function prepareSide(
  path: string,
  pending: Map<string, Buffer>,
  network: CatalogRelease["network"],
) {
  const full = readMedia(path)
  const size = inspectWebp(full)
  execFileSync("magick", ["webp:-", "null:"], { input: full })
  const store = (bytes: Buffer) => {
    const hash = sha256(bytes)
    pending.set(imagePath(network, hash), bytes)
    return hash
  }
  const hash = store(full)
  const derivative = (width: number) =>
    size.width <= width
      ? hash
      : store(
          execFileSync(
            "magick",
            ["webp:-", "-strip", "-resize", String(width), "-quality", "88", "webp:-"],
            {
              input: full,
              maxBuffer: maxMediaBytes,
            },
          ),
        )
  return { "512": derivative(512), "1024": derivative(1024), full: hash }
}

async function prepareRelease(inputFile: string) {
  const destination = localPath(catalogPath)
  const priorContents = readFileSync(destination)
  const catalog = checkCoinCatalog()
  const input: unknown = JSON.parse(readFileSync(inputFile, "utf8"))
  const { frontFile, backFile, ...fields } = publishInputSchema.parse(input)
  const prior = catalog.records.find((coin) => coin.asset === fields.asset)
  if (prior && (prior.itemId !== fields.itemId || prior.collection !== fields.collection))
    throw new Error("Published asset, item ID and collection are permanent")
  if (catalog.records.some((coin) => coin.asset !== fields.asset && coin.itemId === fields.itemId))
    throw new Error("Duplicate Luster item ID")

  const rpc = new URL(process.env.COIN_METADATA_RPC_URL ?? "")
  if (rpc.protocol !== "https:")
    throw new Error("COIN_METADATA_RPC_URL must be a trusted HTTPS RPC")
  const verifiedSlot = await verifyPublication(
    catalog,
    fields,
    new Connection(rpc.href, "finalized"),
  )
  const pending = new Map<string, Buffer>()
  const prepare = (file: string) =>
    prepareSide(resolve(dirname(inputFile), file), pending, catalog.network)
  const record: PhysicalRecord = {
    ...fields,
    verifiedSlot,
    front: prepare(frontFile),
    back: backFile ? prepare(backFile) : undefined,
  }
  const released = parseRelease({
    ...catalog,
    records: [...catalog.records.filter((coin) => coin.asset !== record.asset), record].sort(
      (a, b) => a.asset.localeCompare(b.asset, "en"),
    ),
    retainedMedia: [
      ...new Set([...catalog.retainedMedia, ...(prior ? mediaHashes(prior) : [])]),
    ].sort(),
  })
  const output = JSON.stringify(released, null, 2) + "\n"
  if (Buffer.byteLength(output) > maxCatalogBytes) throw new Error("Coin catalog exceeds 1 MiB")
  validateCatalog(released, (path) => pending.get(path) ?? readMedia(localPath(path)))

  const lock = `${destination}.lock`
  writeFileSync(lock, "", { flag: "wx" })
  const temporary = `${destination}.${process.pid}.tmp`
  try {
    if (!readFileSync(destination).equals(priorContents))
      throw new Error("The catalog changed during preparation. Run preparation again.")
    for (const [path, bytes] of pending) {
      const file = localPath(path)
      mkdirSync(dirname(file), { recursive: true })
      try {
        writeFileSync(file, bytes, { flag: "wx" })
      } catch (error) {
        if (
          !(error instanceof Error) ||
          !("code" in error) ||
          error.code !== "EEXIST" ||
          !readMedia(file).equals(bytes)
        )
          throw error
      }
    }
    writeFileSync(temporary, output, { flag: "wx" })
    renameSync(temporary, destination)
  } finally {
    rmSync(temporary, { force: true })
    rmSync(lock, { force: true })
  }
  console.log(`Prepared ${record.asset} at finalized slot ${verifiedSlot}`)
}

if (import.meta.main) {
  const [, , command, input] = process.argv
  if (command === "prepare" && input) await prepareRelease(resolve(input))
  else if (command === "check") {
    const catalog = checkCoinCatalog()
    console.log(`Validated ${catalog.records.length} physical records on ${catalog.network}`)
  } else throw new Error("Usage: bun scripts/coin-catalog.ts check | prepare <coin.json>")
}
