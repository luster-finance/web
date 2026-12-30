import renderer from "vinext/server/fetch-handler"
export * from "vinext/server/fetch-handler"
import { proofPrefix, publishedProof } from "./ecvrf-proofs"
import type { ProofEnv } from "./env"
import { json } from "./index"
import { setPageHeaders } from "./response-headers"
import { staticAssetMiss, staticAssetPrefix } from "./static-assets"
import { handleV3, Invalid, NotFound, indexRun } from "./v3/api"
import { INDEX_RUN_FAILED, logIndexFailure } from "./v3/indexer"
import type { IndexEnv } from "./v3/types"

interface Context {
  waitUntil(task: Promise<unknown>): void
}

declare const PUBLIC_TESTNET_CRONS: readonly string[]

const testnetHost = "testnet.luster.finance"

function pageResponse(page: Response, url: URL) {
  if (
    url.pathname.replace(/\/$/, "") === "/analytics/frame" ||
    url.pathname.startsWith("/api/") ||
    !page.headers.get("Content-Type")?.startsWith("text/html")
  )
    return page
  const response = new Response(page.body, page)
  response.headers.append("Content-Security-Policy", "frame-ancestors 'none'")
  setPageHeaders(response.headers)
  if (url.hostname === testnetHost && url.protocol === "https:")
    response.headers.set("Strict-Transport-Security", "max-age=86400")
  return response
}

export default {
  ...renderer,
  async fetch(request: Request, env: IndexEnv & ProofEnv, ctx: Context) {
    const url = new URL(request.url)
    const path = url.pathname
    if (path === proofPrefix || path.startsWith(proofPrefix + "/"))
      return publishedProof(request, env.ECVRF_PROOFS)
    // The assets router serves matches before invoking this Worker.
    if (path.startsWith(staticAssetPrefix)) return new Response(null, staticAssetMiss)
    if (
      url.hostname === testnetHost &&
      url.protocol === "http:" &&
      (request.method === "GET" || request.method === "HEAD") &&
      request.headers.get("RSC") !== "1" &&
      !path.startsWith("/api/") &&
      path.replace(/\/$/, "") !== "/analytics/frame"
    ) {
      url.protocol = "https:"
      url.host = testnetHost
      url.port = ""
      return Response.redirect(url, 308)
    }
    if (import.meta.env.MODE === "design-review") {
      const response = await (
        await import("../scripts/design-review/worker")
      ).designRequest(request)
      if (response) return pageResponse(response, url)
    } else if (path === "/design-review" || path === "/api/design-rpc") {
      return new Response(null, { status: 404 })
    }
    if (!path.startsWith("/api/")) {
      // An unknown address follows the URL's language too. Its 404 page reads this header.
      const pageRequest = new Request(request)
      pageRequest.headers.set("x-luster-url-language", url.searchParams.get("lang") ?? "")
      const page = await renderer.fetch(pageRequest, env, ctx)
      const known =
        path === "/" ||
        /^\/coins\/\d{1,3}\/?$/.test(path) ||
        ["/market", "/profile", "/trade-demo"].includes(path.replace(/\/$/, ""))
      if (!known) return pageResponse(page, url)
      const response = new Response(page.body, page)
      response.headers.set("Cache-Control", "private, no-store")
      response.headers.append("Vary", "Accept-Language, Cookie")
      return pageResponse(response, url)
    }
    if (!path.startsWith("/api/v3/")) return renderer.fetch(request, env, ctx)
    try {
      const { status, body } = await handleV3(request, env, {
        local: ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname),
        waitUntil: (task) => ctx.waitUntil(task),
      })
      return json(body, status)
    } catch (error) {
      if (error instanceof Invalid) return json({ error: error.message, code: "bad_request" }, 400)
      if (error instanceof NotFound) return json({ error: error.message, code: "not_found" }, 404)
      logIndexFailure("request", error)
      return json(
        { error: "The index could not answer. Try again in a moment.", code: "internal" },
        500,
      )
    }
  },
  scheduled(event: { cron: string }, env: IndexEnv, ctx: Context) {
    if (import.meta.env.MODE === "design-review") return
    ctx.waitUntil(
      indexRun(env, {
        scheduled: { cron: event.cron, publicTestnetCrons: PUBLIC_TESTNET_CRONS },
      }).catch((error) => {
        logIndexFailure("scheduled update", error)
        throw new Error(INDEX_RUN_FAILED)
      }),
    )
  },
}
