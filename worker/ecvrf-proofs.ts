import bs58 from "bs58"

export interface ProofBucket {
  get(key: string): Promise<{ body: ReadableStream<Uint8Array> } | null>
  head(key: string): Promise<object | null>
}

export const proofPrefix = "/ecvrf-proofs"
const keyPath = /^\/ecvrf-proofs\/([^/]+)\/([^/]+)\/([^/]+)\/([^/]+)\.json$/

function encodedBytes(value: string, byteLength: number) {
  if (value.length < byteLength || value.length > Math.ceil(byteLength * 1.38)) return false
  try {
    return bs58.decode(value).length === byteLength
  } catch {
    return false
  }
}

export async function publishedProof(request: Request, bucket?: ProofBucket) {
  const { pathname } = new URL(request.url)
  const parts = keyPath.exec(pathname)
  const headers = {
    "access-control-allow-origin": "*",
    "cache-control": "no-store",
  }
  if (
    !parts ||
    !parts.slice(1, 4).every((part) => encodedBytes(part, 32)) ||
    !encodedBytes(parts[4]!, 64)
  )
    return new Response(null, { status: 404, headers })
  if (request.method !== "GET" && request.method !== "HEAD")
    return new Response(null, { status: 405, headers: { ...headers, allow: "GET, HEAD" } })
  if (bucket) {
    const key = pathname.slice(1)
    try {
      const contentHeaders = {
        ...headers,
        "content-type": "application/json",
        "x-content-type-options": "nosniff",
      }
      if (request.method === "HEAD") {
        if (await bucket.head(key)) return new Response(null, { headers: contentHeaders })
      } else {
        const entry = await bucket.get(key)
        if (entry) return new Response(entry.body, { headers: contentHeaders })
      }
      return new Response(null, { status: 404, headers })
    } catch {
      // R2 is unavailable. The same address can still be retried.
    }
  }
  return new Response(null, { status: 503, headers })
}
