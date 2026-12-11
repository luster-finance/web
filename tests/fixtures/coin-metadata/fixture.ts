import { readFileSync } from "node:fs"

import { sha256 } from "../../../scripts/coin-media"
import { imagePath, mediaHashes, parseRelease } from "../../../src/inventory/physical"

export const syntheticAsset = "k7FaK87WHGVXzkaoHb7CdVPgkKDQhZ29VLDeBVbDfYn"
export const syntheticCollection = "p2Yicb86aZig616Eav2VWG9vuXR5mEqhtzshZYBxzsV"
export const frontOnly = "swqrv48gsrwpBFbftEwnP2vB4jckpvfGJfXkwaniLCC"
export const unknownAsset = "ws91DX9HBAAxGW77BZs5FogRDwpRtcUpiLBpKdPTfWu"
export const wrongCollection = "21nS9Wz9sUTQ6MkcYUtnN8aSfPA26xJJP7zqshfzCzqc"
export const legacyAsset = "Bc2btSP2LgwjdHvoUDnPSfcQNj4SAM2qBGQWvKr9v2iE"
export const syntheticMedia = {
  full: readFileSync(new URL("./front-full.webp", import.meta.url)),
  "512": readFileSync(new URL("./front-512.webp", import.meta.url)),
  "1024": readFileSync(new URL("./front-1024.webp", import.meta.url)),
  back: readFileSync(new URL("./back.webp", import.meta.url)),
}

export const correctedMedia = {
  front: readFileSync(new URL("./front-corrected.webp", import.meta.url)),
  back: readFileSync(new URL("./back-corrected.webp", import.meta.url)),
}

export function syntheticRelease(origin: string) {
  const back = sha256(syntheticMedia.back)
  const record = {
    kind: "physical",
    itemId: "luster-synthetic-fixture",
    asset: syntheticAsset,
    collection: syntheticCollection,
    verifiedSlot: 1,
    name: "Synthetic fixture coin",
    description: "Synthetic test fixture. No physical coin.",
    attributes: { denomination: "Fixture denomination", metal: "Fixture metal" },
    front: {
      full: sha256(syntheticMedia.full),
      "512": sha256(syntheticMedia["512"]),
      "1024": sha256(syntheticMedia["1024"]),
    },
    back: { full: back, "512": back, "1024": back },
  }
  const catalog = parseRelease({
    version: 1,
    network: "mainnet",
    origin,
    collections: [syntheticCollection],
    records: [
      record,
      { ...record, asset: frontOnly, itemId: "luster-synthetic-front-only", back: undefined },
    ],
    retainedMedia: [],
  })
  const images = new Map(
    Object.values(syntheticMedia).map((bytes) => [
      imagePath(catalog.network, sha256(bytes)),
      bytes,
    ]),
  )
  return { catalog, images }
}

export function photoRevision(origin: string, mode: "photo-original" | "photo-corrected") {
  const { catalog, images } = syntheticRelease(origin)
  const original = catalog.records.find(({ asset }) => asset === syntheticAsset)
  if (!original) throw new Error("Missing synthetic record")
  const variants = (bytes: typeof correctedMedia.front) => {
    const hash = sha256(bytes)
    images.set(imagePath(catalog.network, hash), bytes)
    return { full: hash, "512": hash, "1024": hash }
  }
  return {
    catalog: parseRelease(
      mode === "photo-corrected"
        ? {
            ...catalog,
            records: [
              {
                ...original,
                front: variants(correctedMedia.front),
                back: variants(correctedMedia.back),
              },
            ],
            retainedMedia: [...new Set(mediaHashes(original))],
          }
        : { ...catalog, records: [original] },
    ),
    images,
  }
}
