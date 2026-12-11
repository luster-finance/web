import { isAddress } from "@solana/addresses"

import { ORIGIN } from "../../src/inventory/metadata"
import {
  canonicalOrigin,
  catalogPath,
  hashSchema,
  imagePath,
  maxCatalogBytes,
  mediaHashes,
  networkSchema,
  parseRelease,
  type CatalogNetwork,
  type ImageWidth,
  type PhysicalRecord,
} from "../../src/inventory/physical"
import type { LiveEnv } from "../live/env"
import { demoByAddress } from "./demo"

const revalidate = "public, max-age=60, must-revalidate"
const noStore = "no-store"
const webp = "image/webp"
const defaultWidth = "1024"
const routes = /^\/(metadata|front|back|coin-media|coin-catalog)(?:\/|$)/

export const isCoinMetadataRoute = (path: string) => routes.test(path)

function respond(request: Request, body: BodyInit | null, init: ResponseInit) {
  const headers = new Headers(init.headers)
  headers.set("Access-Control-Allow-Origin", "*")
  headers.set("X-Content-Type-Options", "nosniff")
  return new Response(request.method === "HEAD" ? null : body, { ...init, headers })
}

function error(request: Request, status: number, code: string) {
  return respond(request, JSON.stringify({ code }), {
    status,
    headers: {
      "Cache-Control": noStore,
      "Content-Type": "application/json",
      ...(status === 405 && { Allow: "GET, HEAD" }),
    },
  })
}

function imageWidth(query: URLSearchParams): ImageWidth | undefined {
  if (query.size === 0) return defaultWidth
  const width = query.get("width")
  if (query.size === 1 && (width === "512" || width === defaultWidth || width === "full"))
    return width
}

function physicalJson(coin: PhysicalRecord, origin: string, network: CatalogNetwork) {
  const file = (hash: string) => ({ uri: origin + imagePath(network, hash), type: webp })
  const attributes = [
    ["Luster Item ID", coin.itemId],
    ["Denomination", coin.attributes.denomination],
    ["Issuer", coin.attributes.issuer],
    ["Mint", coin.attributes.mint],
    ["Period", coin.attributes.period],
    ["Year", coin.attributes.year],
    ["Metal", coin.attributes.metal],
    ["Grading Service", coin.grading?.service],
    ["Grading Number", coin.grading?.number],
    ["Grade", coin.grading?.grade],
  ].flatMap(([trait_type, value]) => (value === undefined ? [] : [{ trait_type, value }]))
  const front = file(coin.front[defaultWidth])
  const back = coin.back && file(coin.back[defaultWidth])
  return {
    name: coin.name,
    description: coin.description,
    image: front.uri,
    external_url: coin.externalUrl,
    attributes,
    properties: { category: "image", files: back ? [front, back] : [front] },
    schema: "luster.physical-coin",
    schema_version: 1,
    provenance:
      coin.source || coin.grading
        ? { source: coin.source, grading_proof: coin.grading?.proof }
        : undefined,
  }
}

function matchesIfNoneMatch(value: string | null, etag: string) {
  if (!value) return false
  if (value === "*") return true

  // RFC 9110 permits commas inside opaque tags and empty elements between tags.
  const element = /[ \t]*(?:(?:W\/)?("[\x21\x23-\x7E\x80-\xFF]*")[ \t]*)?(?:,|$)/y
  let matches = false
  while (element.lastIndex < value.length) {
    const next = element.exec(value)
    if (!next) return false
    if (next[1] === etag) matches = true
  }
  return matches
}

function validatedResponse(
  request: Request,
  body: BodyInit | null,
  etag: string,
  cacheControl: string,
  contentType: string,
) {
  const matches = matchesIfNoneMatch(request.headers.get("If-None-Match"), etag)
  return respond(request, matches ? null : body, {
    status: matches ? 304 : 200,
    headers: { "Cache-Control": cacheControl, ETag: etag, "Content-Type": contentType },
  })
}

async function readCatalog(source: Response) {
  if (
    source.status !== 200 ||
    !source.body ||
    !source.headers.get("Content-Type")?.startsWith("application/json")
  )
    throw new Error("Catalog source is unavailable")
  const reader = source.body.getReader()
  const decoder = new TextDecoder()
  let bytes = 0
  let json = ""
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > maxCatalogBytes) {
      await reader.cancel()
      throw new Error("Catalog exceeds the size limit")
    }
    json += decoder.decode(value, { stream: true })
  }
  const input: unknown = JSON.parse(json + decoder.decode())
  return parseRelease(input)
}

export async function handleCoinMetadata(request: Request, url: URL, env: LiveEnv) {
  const [, route, key, filename, ...suffix] = url.pathname.split("/")
  if (route === "coin-catalog") return error(request, 404, "route_not_found")
  if (request.method !== "GET" && request.method !== "HEAD")
    return error(request, 405, "method_not_allowed")

  const isMedia = route === "coin-media"
  if (!key || suffix.length || (isMedia ? !filename : filename !== undefined))
    return error(request, 404, "route_not_found")
  const hash = isMedia && filename?.endsWith(".webp") ? filename.slice(0, -5) : ""
  if (isMedia && !hashSchema.safeParse(hash).success) return error(request, 404, "route_not_found")
  if (!isMedia && !isAddress(key)) return error(request, 400, "invalid_address")
  const side = route === "front" || route === "back" ? route : null
  const width = side ? imageWidth(url.searchParams) : undefined
  if (side ? !width : url.searchParams.size > 0) return error(request, 400, "invalid_query")

  try {
    const network = networkSchema.parse(env.COIN_METADATA_NETWORK ?? "devnet")
    const origin = canonicalOrigin(env.COIN_METADATA_ORIGIN ?? ORIGIN, network)
    if (isMedia && key !== network) return error(request, 404, "media_not_found")
    const assets = env.ASSETS
    if (!assets) throw new Error("ASSETS is unavailable")
    const read = (path: string, method = "GET") =>
      assets.fetch(new Request(new URL(path, "https://assets.invalid"), { method }))
    const redirect = async (location: string, contentType: string) => {
      const target = await read(location, "HEAD")
      if (!target.ok || !target.headers.get("Content-Type")?.startsWith(contentType))
        throw new Error("Published target is unavailable")
      return respond(request, null, {
        status: 302,
        headers: { Location: location, "Cache-Control": revalidate },
      })
    }

    const demo = network === "devnet" && demoByAddress.get(key)
    if (demo) {
      if (route === "back") return error(request, 404, "side_not_available")
      return await (side ? redirect(demo.front, webp) : redirect(demo.path, "application/json"))
    }

    const catalog = await readCatalog(await read(catalogPath))
    if (catalog.network !== network || catalog.origin !== origin)
      throw new Error("Catalog scope does not match the Worker")

    if (isMedia) {
      const publishedHash =
        catalog.retainedMedia.find((value) => value === hash) ??
        catalog.records.flatMap(mediaHashes).find((value) => value === hash)
      if (!publishedHash) return error(request, 404, "media_not_found")
      const image = await read(imagePath(network, publishedHash), request.method)
      if (!image.ok || image.headers.get("Content-Type") !== webp)
        throw new Error("Published media is unavailable")
      const response = validatedResponse(
        request,
        image.body,
        `"${publishedHash}"`,
        "public, max-age=31536000, immutable",
        webp,
      )
      if (response.status === 304) await image.body?.cancel()
      return response
    }

    const coin = catalog.records.find((record) => record.asset === key)
    if (!coin || demoByAddress.has(key)) return error(request, 404, "asset_not_found")
    if (side && width) {
      const variants = coin[side]
      if (!variants) return error(request, 404, "side_not_available")
      return await redirect(imagePath(network, variants[width]), webp)
    }
    const body = JSON.stringify(physicalJson(coin, origin, network))
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body))
    return validatedResponse(
      request,
      body,
      `"${new Uint8Array(digest).toHex()}"`,
      revalidate,
      "application/json; charset=utf-8",
    )
  } catch {
    console.error({ event: "coin_metadata_unavailable", route })
    return error(request, 503, "metadata_unavailable")
  }
}
