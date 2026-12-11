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

const repoRoot = fileURLToPath(new URL("../", import.meta.url))
const localPath = (path: string, root = repoRoot) => resolve(root, "public", "." + path)
type PublicationRpc = Pick<Connection, "getGenesisHash" | "getMultipleAccountsInfoAndContext">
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

function parseCatalogBytes(bytes: Buffer) {
  if (bytes.length > maxCatalogBytes) throw new Error("Coin catalog exceeds 1 MiB")
  const input: unknown = JSON.parse(bytes.toString("utf8"))
  return parseRelease(input)
}

export function checkCoinCatalog() {
  const catalog = parseCatalogBytes(readFileSync(localPath(catalogPath)))
  validateCatalog(catalog)
  return catalog
}

export async function verifyPublication(
  catalog: CatalogRelease,
  coin: Pick<PhysicalInput, "asset" | "collection">,
  rpc: PublicationRpc,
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
  const derivative = (width: number) => {
    if (size.width <= width) return hash
    const bytes = execFileSync(
      "magick",
      ["webp:-", "-resize", String(width), "-quality", "88", "webp:-"],
      { input: full, maxBuffer: maxMediaBytes },
    )
    const { profile } = inspectWebp(bytes)
    if (size.profile && (!profile || !size.profile.equals(profile)))
      throw new Error(`ImageMagick did not preserve the ICC profile in the ${width}px derivative`)
    return store(bytes)
  }
  return { "512": derivative(512), "1024": derivative(1024), full: hash }
}

export async function prepareRelease(inputFile: string, rpc: PublicationRpc, root = repoRoot) {
  const pathInPublic = (path: string) => localPath(path, root)
  const destination = pathInPublic(catalogPath)
  const priorContents = readFileSync(destination)
  const catalog = parseCatalogBytes(priorContents)
  const input: unknown = JSON.parse(readFileSync(inputFile, "utf8"))
  const { frontFile, backFile, ...fields } = publishInputSchema.parse(input)
  const prior = catalog.records.find((coin) => coin.asset === fields.asset)
  if (prior && (prior.itemId !== fields.itemId || prior.collection !== fields.collection))
    throw new Error("Published asset, item ID and collection are permanent")
  if (catalog.records.some((coin) => coin.asset !== fields.asset && coin.itemId === fields.itemId))
    throw new Error("Duplicate Luster item ID")

  const verifiedSlot = await verifyPublication(catalog, fields, rpc)
  const pending = new Map<string, Buffer>()
  const prepare = (file: string) =>
    prepareSide(resolve(dirname(inputFile), file), pending, catalog.network)
  const back =
    backFile === undefined ? prior?.back : backFile === null ? undefined : prepare(backFile)
  const record: PhysicalRecord = {
    ...fields,
    verifiedSlot,
    front: prepare(frontFile),
    back,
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
  const load = (path: string) => pending.get(path) ?? readMedia(pathInPublic(path))
  validateCatalog(catalog, load)
  validateCatalog(released, load)

  const lock = resolve(root, ".coin-catalog-prepare")
  try {
    mkdirSync(lock)
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") throw error
    throw new Error(
      `Catalog preparation is locked at ${lock}. Check its pid file. If the other preparation is still running, wait. Otherwise confirm no operator is using this worktree, remove that directory and retry.`,
    )
  }
  const temporary = resolve(lock, "next")
  try {
    writeFileSync(resolve(lock, "pid"), `${process.pid}\n`)
    if (!readFileSync(destination).equals(priorContents))
      throw new Error("The catalog changed during preparation. Run preparation again.")
    for (const [path, bytes] of pending) {
      const file = pathInPublic(path)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(temporary, bytes, { flag: "wx" })
      renameSync(temporary, file)
    }
    writeFileSync(temporary, output, { flag: "wx" })
    renameSync(temporary, destination)
  } finally {
    rmSync(lock, { recursive: true, force: true })
  }
  console.log(`Prepared ${record.asset} at finalized slot ${verifiedSlot}`)
}

if (import.meta.main) {
  const [, , command, input] = process.argv
  if (command === "prepare" && input) {
    const rpc = new URL(process.env.COIN_METADATA_RPC_URL ?? "")
    if (rpc.protocol !== "https:")
      throw new Error("COIN_METADATA_RPC_URL must be a trusted HTTPS RPC")
    await prepareRelease(resolve(input), new Connection(rpc.href, "finalized"))
  } else if (command === "check") {
    const catalog = checkCoinCatalog()
    console.log(`Validated ${catalog.records.length} physical records on ${catalog.network}`)
  } else throw new Error("Usage: bun scripts/coin-catalog.ts check | prepare <coin.json>")
}
