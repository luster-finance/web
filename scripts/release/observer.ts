import { createHash } from "node:crypto"

export type ProbeReply = {
  path: string
  status: number
  sha256: string
  bytes: number
  colo: string
  mime: string
  noStore: boolean
  /** Build files that an HTML page loads. */
  statics?: string[]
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
          const body = new Uint8Array(await response.arrayBuffer())
          const mime = response.headers.get("content-type") ?? ""
          replies.push({
            path,
            status: response.status,
            sha256: createHash("sha256").update(body).digest("hex"),
            bytes: body.length,
            colo: response.headers.get("cf-ray")?.split("-").at(-1) ?? "",
            mime,
            noStore: /(?:^|,\s*)no-store(?:,|$)/i.test(response.headers.get("cache-control") ?? ""),
            statics: mime.startsWith("text/html")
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
