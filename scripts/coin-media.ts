import { createHash } from "node:crypto"
import { readFileSync, statSync } from "node:fs"

import {
  imagePath,
  maxMediaBytes,
  mediaHashes,
  type CatalogRelease,
} from "../src/inventory/physical.ts"

export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")

export function inspectWebp(bytes: Buffer) {
  const at = (position: number, size: number) => bytes.toString("ascii", position, position + size)
  if (
    bytes.length < 25 ||
    bytes.length > maxMediaBytes ||
    at(0, 4) !== "RIFF" ||
    bytes.readUInt32LE(4) !== bytes.length - 8 ||
    at(8, 4) !== "WEBP"
  )
    throw new Error("Expected WebP bytes within 8 MiB")
  let frame: { width: number; height: number } | undefined
  let canvas: typeof frame
  let profile: Buffer | undefined
  for (let offset = 12; offset < bytes.length;) {
    if (offset + 8 > bytes.length) throw new Error("Incomplete WebP chunk")
    const type = at(offset, 4)
    const size = bytes.readUInt32LE(offset + 4)
    const start = offset + 8
    offset = start + size + (size % 2)
    if (offset > bytes.length) throw new Error("Incomplete WebP chunk")
    // EXIF and XMP may contain private metadata. ANIM/ANMF and unknown chunks are also rejected.
    if (type === "ICCP" && !profile) {
      profile = bytes.subarray(start, start + size)
      continue
    }
    if (type === "ALPH") continue
    if (type === "VP8X" && size === 10 && !(bytes[start] & 0x0e) && !canvas) {
      canvas = {
        width: bytes.readUIntLE(start + 4, 3) + 1,
        height: bytes.readUIntLE(start + 7, 3) + 1,
      }
    } else if (
      !frame &&
      type === "VP8 " &&
      size >= 10 &&
      bytes.readUIntLE(start + 3, 3) === 0x2a019d
    ) {
      frame = {
        width: bytes.readUInt16LE(start + 6) & 0x3fff,
        height: bytes.readUInt16LE(start + 8) & 0x3fff,
      }
    } else if (!frame && type === "VP8L" && size >= 5 && bytes[start] === 0x2f) {
      const dimensions = bytes.readUInt32LE(start + 1)
      frame = { width: (dimensions & 0x3fff) + 1, height: ((dimensions >>> 14) & 0x3fff) + 1 }
    } else {
      throw new Error("Expected a single WebP frame without private metadata")
    }
  }
  if (
    !frame ||
    Math.min(frame.width, frame.height) < 1 ||
    Math.max(frame.width, frame.height) > 4096 ||
    (canvas && (frame.width !== canvas.width || frame.height !== canvas.height))
  )
    throw new Error("Invalid WebP dimensions or dimensions exceed 4096 pixels")
  return { ...frame, profile }
}

export function readMedia(path: string) {
  const stat = statSync(path)
  if (!stat.isFile() || stat.size > maxMediaBytes)
    throw new Error(`Expected a media file within 8 MiB at ${path}`)
  return readFileSync(path)
}

export function validateMedia(catalog: CatalogRelease, load: (path: string) => Buffer) {
  const hashes = new Set([...catalog.retainedMedia, ...catalog.records.flatMap(mediaHashes)])
  const sizes = new Map(
    [...hashes].map((hash) => {
      const path = imagePath(catalog.network, hash)
      const bytes = load(path)
      if (sha256(bytes) !== hash) throw new Error(`SHA-256 mismatch for ${path}`)
      return [hash, inspectWebp(bytes)]
    }),
  )
  for (const record of catalog.records) {
    for (const side of [record.front, record.back]) {
      if (!side) continue
      const full = sizes.get(side.full)
      if (!full) throw new Error("Missing full-size media")
      for (const target of ["512", "1024"] satisfies ("512" | "1024")[]) {
        const variant = side[target]
        const size = sizes.get(variant)
        const width = Math.min(Number(target), full.width)
        if (
          !size ||
          size.width !== width ||
          Math.abs(size.height - (full.height * width) / full.width) > 1 ||
          (full.width <= Number(target) && variant !== side.full)
        )
          throw new Error(`Invalid ${target}px derivative for ${record.itemId}`)
      }
    }
  }
}
