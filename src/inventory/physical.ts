import { isAddress } from "@solana/addresses"
import * as z from "zod/mini"

import clusters from "../contracts/clusters.json" with { type: "json" }
import { ORIGIN } from "./metadata.ts"

export const catalogPath = "/coin-catalog/release.json"
export const maxCatalogBytes = 1_048_576
export const maxMediaBytes = 8_388_608
export const demoCollection = "hMA9o44FaF1ZGfzDxFtkRXxnF2CqbLnNemVvKxx42Tr"
export const genesisHashes = {
  devnet: clusters.devnet.genesisHash,
  mainnet: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
}
export const networkSchema = z.enum(["devnet", "mainnet"])
export type CatalogNetwork = z.infer<typeof networkSchema>
export const addressSchema = z.pipe(
  z.string(),
  z.transform((value, ctx) => {
    if (isAddress(value)) return value
    ctx.issues.push({ code: "custom", input: value, message: "Expected a 32-byte Solana address" })
    return z.NEVER
  }),
)
export const hashSchema = z.string().check(z.regex(/^[a-f0-9]{64}$/))
const label = z.string().check(z.trim(), z.minLength(1), z.maxLength(120))
const link = z.url({ protocol: /^https$/ }).check(
  z.refine((value) => {
    if (!URL.canParse(value)) return false
    const url = new URL(value)
    return !url.username && !url.password && url.href === value
  }),
)
const attributes = z.strictObject({
  denomination: label,
  issuer: z.optional(label),
  mint: z.optional(label),
  period: z.optional(label),
  year: z.optional(label),
  metal: label,
})
const physicalFields = {
  kind: z.literal("physical"),
  itemId: z.string().check(z.regex(/^luster-[a-z0-9][a-z0-9-]{0,47}$/)),
  asset: addressSchema,
  collection: addressSchema,
  name: label,
  description: z.string().check(z.trim(), z.minLength(1), z.maxLength(1000)),
  attributes,
  externalUrl: z.optional(link),
  source: z.optional(link),
  grading: z.optional(z.strictObject({ service: label, number: label, grade: label, proof: link })),
}
const variants = z.strictObject({ "512": hashSchema, "1024": hashSchema, full: hashSchema })
export const publishInputSchema = z.strictObject({
  ...physicalFields,
  frontFile: z.string().check(z.minLength(1)),
  backFile: z.optional(z.nullable(z.string().check(z.minLength(1)))),
})
const physicalRecordSchema = z.strictObject({
  ...physicalFields,
  verifiedSlot: z.int().check(z.positive()),
  front: variants,
  back: z.optional(variants),
})
const releaseSchema = z.strictObject({
  version: z.literal(1),
  network: networkSchema,
  origin: z.string().check(z.maxLength(255)),
  collections: z.array(addressSchema).check(z.maxLength(100)),
  records: z.array(physicalRecordSchema).check(z.maxLength(500)),
  retainedMedia: z.array(hashSchema).check(z.maxLength(10_000)),
})

export type PhysicalRecord = z.infer<typeof physicalRecordSchema>
export type CatalogRelease = z.infer<typeof releaseSchema>
export type PhysicalInput = z.infer<typeof publishInputSchema>
export type ImageWidth = keyof PhysicalRecord["front"]

export function canonicalOrigin(value: string, network: CatalogNetwork) {
  const url = new URL(value)
  const loopback = url.protocol === "http:" && url.hostname === "127.0.0.1"
  if (
    (url.protocol !== "https:" && !loopback) ||
    url.origin !== value ||
    url.username ||
    url.password ||
    (network === "mainnet" && value === ORIGIN)
  )
    throw new Error("Expected the configured catalog origin")
  return url.origin
}

export function parseRelease(input: unknown): CatalogRelease {
  const release = releaseSchema.parse(input)
  canonicalOrigin(release.origin, release.network)
  if (new Set(release.collections).size !== release.collections.length)
    throw new Error("Duplicate approved collection")
  const collections = new Set(release.collections)
  if (collections.has(addressSchema.parse(demoCollection)))
    throw new Error("The demo collection cannot contain physical catalog records")
  const assets = new Set<string>()
  const items = new Set<string>()
  for (const coin of release.records) {
    if (assets.has(coin.asset) || items.has(coin.itemId))
      throw new Error("Duplicate asset address or Luster item ID")
    if (!collections.has(coin.collection) || coin.asset === coin.collection)
      throw new Error("Asset must belong to an approved Core collection")
    assets.add(coin.asset)
    items.add(coin.itemId)
  }
  return release
}

export function mediaHashes(coin: PhysicalRecord) {
  return [...Object.values(coin.front), ...Object.values(coin.back ?? {})]
}

export const imagePath = (network: CatalogNetwork, hash: string) =>
  `/coin-media/${network}/${hash}.webp`
