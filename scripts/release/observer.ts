import { createHash } from "node:crypto"

export type ProbeReply = {
  path: string
  status: number
  sha256: string
  bytes: number
  colo: string
  mime: string
  noStore: boolean
  at: string
  version: string
  bridge?: string
  /** Build files that an HTML page loads. */
  statics?: string[]
}

export const bridgeProbePath = "/_next/static/release-bridge"
export const bridgeHeader = "x-luster-release-bridge"
const versionHeader = "x-luster-worker-version"

export type StaticFailure = {
  path: string
  status: number | null
  observer: string
  colo?: string
  version: string
  at: string
}

export type BridgeIdentity = { rollout: string; version: string }

export function answeringVersion(
  reply: Pick<ProbeReply, "version" | "bridge"> | undefined,
  bridge?: BridgeIdentity,
) {
  if (reply && reply.version !== "unknown") return reply.version
  return bridge && reply?.bridge === bridge.rollout ? bridge.version : "unknown"
}

export function responseIdentity(headers: Headers) {
  const version = headers.get(versionHeader) ?? ""
  const colo = headers.get("cf-ray")?.split("-").at(-1) ?? ""
  const bridge = headers.get(bridgeHeader)
  return {
    version: /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(version) ? version : "unknown",
    colo: /^[A-Z]{3}$/.test(colo) ? colo : "",
    bridge: /^web-[a-f0-9]{12}-[a-f0-9-]{36}$/.test(bridge ?? "") ? bridge! : undefined,
  }
}
export type ProbeRequest = {
  origin: string
  paths: string[]
  concurrency: number
  timeout?: number
}

/** This file also runs under Node at each SSH vantage point. */
export async function fetchAssets(job: ProbeRequest) {
  const deadline = job.timeout === undefined ? Infinity : performance.now() + job.timeout
  let index = 0
  const replies: ProbeReply[] = []
  await Promise.all(
    Array.from({ length: job.concurrency }, async () => {
      for (let next = index++; next < job.paths.length; next = index++) {
        const remaining = deadline - performance.now()
        if (remaining <= 0) return
        const path = job.paths[next]
        const url = new URL(path.split("/").map(encodeURIComponent).join("/"), job.origin)
        try {
          const response = await fetch(url, {
            headers: {
              "Accept-Encoding": "identity",
              "Cache-Control": "no-cache",
              "User-Agent": "Luster release verification",
            },
            redirect: "manual",
            signal: AbortSignal.timeout(Math.min(15_000, Math.ceil(remaining))),
          })
          const at = new Date().toISOString()
          const buffer = await response.arrayBuffer().catch(() => undefined)
          const body = buffer && new Uint8Array(buffer)
          const mime = response.headers.get("content-type") ?? ""
          replies.push({
            path,
            status: response.status,
            sha256: body ? createHash("sha256").update(body).digest("hex") : "",
            bytes: body?.length ?? -1,
            ...responseIdentity(response.headers),
            at,
            mime,
            noStore: /(?:^|,\s*)no-store(?:,|$)/i.test(response.headers.get("cache-control") ?? ""),
            statics:
              body && mime.startsWith("text/html")
                ? Array.from(
                    new TextDecoder()
                      .decode(body)
                      .matchAll(/\s(?:src|href)="\/_next\/static\/([^"?#]+)/g),
                    ([, file]) => file,
                  )
                : undefined,
          })
        } catch {
          // An absent reply is a failing check and will be retried with the other misses.
        }
      }
    }),
  )
  return replies
}
