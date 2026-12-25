import { expect, test } from "bun:test"

import bs58 from "bs58"

import { publishedProof, type ProofBucket } from "../worker/ecvrf-proofs"

const key = (byte: number, size = 32) => bs58.encode(new Uint8Array(size).fill(byte))
const parts = [key(2), key(3), key(4), key(5, 64) + ".json"]
const path = "/ecvrf-proofs/" + parts.join("/")
const request = (pathname = path, method = "GET") =>
  new Request("https://site.test" + pathname, { method })

const headersForMiss = {
  "access-control-allow-origin": "*",
  "cache-control": "no-store",
}

test("GET serves an exact R2 object and HEAD returns only its JSON headers", async () => {
  const stored = new TextEncoder().encode('{ "format": "ecvrf-proof-1", "例": 1 }\r\n')
  const read: string[] = []
  const bucket: ProofBucket = {
    async get(key) {
      read.push(key)
      return { body: new Response(stored).body! }
    },
    async head(key) {
      read.push(key)
      return {}
    },
  }
  const response = await publishedProof(request(), bucket)
  expect(response.status).toBe(200)
  expect(response.headers.get("content-type")).toBe("application/json")
  expect(response.headers.get("access-control-allow-origin")).toBe("*")
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(stored)
  const head = await publishedProof(request(path, "HEAD"), bucket)
  expect(head.status).toBe(200)
  expect(head.headers.get("content-type")).toBe("application/json")
  expect(await head.text()).toBe("")
  expect(read).toEqual([path.slice(1), path.slice(1)])
})

test("a missing object is an empty 404 and an unavailable bucket is an empty 503", async () => {
  const missing: ProofBucket = { get: async () => null, head: async () => null }
  const reject = async () => {
    throw new Error("storage unavailable")
  }
  const unavailable: ProofBucket = { get: reject, head: reject }
  for (const method of ["GET", "HEAD"]) {
    for (const [bucket, status] of [
      [missing, 404],
      [unavailable, 503],
      [undefined, 503],
    ] as const) {
      const response = await publishedProof(request(path, method), bucket)
      expect(response.status).toBe(status)
      expect(await response.text()).toBe("")
      for (const [name, value] of Object.entries(headersForMiss))
        expect(response.headers.get(name)).toBe(value)
    }
  }
})

test("invalid public paths and write methods never read R2 or return an HTML success", async () => {
  const unexpected = () => {
    throw new Error("R2 was accessed")
  }
  const bucket: ProofBucket = { get: unexpected, head: unexpected }
  for (const invalid of [
    "/ecvrf-proofs",
    "/ecvrf-proofs/",
    path + "/",
    path.replace(parts[0]!, "x"),
    path.replace(parts[1]!, "%32".repeat(32)),
    path.replace(parts[2]!, key(4, 31)),
    path.replace(parts[3]!, key(5, 63) + ".json"),
    path.replace(".json", ".html"),
  ]) {
    const response = await publishedProof(request(invalid), bucket)
    expect(response.status).toBe(404)
    expect(await response.text()).toBe("")
  }
  for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) {
    const response = await publishedProof(request(path, method), bucket)
    expect(response.status).toBe(405)
    expect(response.headers.get("allow")).toBe("GET, HEAD")
  }
})
