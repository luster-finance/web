import renderer from "vinext/server/fetch-handler"
export * from "vinext/server/fetch-handler"
import { json } from "./index"
import { staticAssetMiss, staticAssetPrefix } from "./static-assets"
import { handleV3, Invalid, NotFound, indexRun } from "./v3/api"
import type { IndexEnv } from "./v3/types"

interface Context {
  waitUntil(task: Promise<unknown>): void
}

function isMissingDocument(request: Request, url: URL) {
  if (request.method !== "GET" && request.method !== "HEAD") return false
  const path = url.pathname.replace(/\/$/, "")
  if (path === "/analytics/frame" || path === "/api" || path.startsWith("/api/")) return false
  if (path.slice(path.lastIndexOf("/") + 1).includes(".")) return false
  if (request.headers.get("RSC") === "1" || url.searchParams.has("_rsc")) return false
  const accept = request.headers.get("Accept")
  return !accept || accept.includes("text/html") || accept === "*/*"
}

export default {
  ...renderer,
  async fetch(request: Request, env: IndexEnv, ctx: Context) {
    const url = new URL(request.url)
    const path = url.pathname
    if (import.meta.env.MODE === "design-review") {
      const response = await (
        await import("../scripts/design-review/worker")
      ).designRequest(request)
      if (response) return response
    } else if (path === "/design-review" || path === "/api/design-rpc") {
      return new Response(null, { status: 404 })
    }
    // The assets router serves matches before invoking this Worker.
    if (path.startsWith(staticAssetPrefix)) return new Response(null, staticAssetMiss)
    if (
      path === "/" ||
      /^\/coins\/\d{1,3}\/?$/.test(path) ||
      ["/market", "/profile", "/trade-demo"].includes(path.replace(/\/$/, "")) ||
      isMissingDocument(request, url)
    ) {
      const pageRequest = new Request(request)
      pageRequest.headers.set("x-luster-url-language", url.searchParams.get("lang") ?? "")
      const page = await renderer.fetch(pageRequest, env, ctx)
      const response = new Response(page.body, page)
      response.headers.set("Cache-Control", "private, no-store")
      response.headers.append("Vary", "Accept-Language, Cookie")
      return response
    }
    if (!url.pathname.startsWith("/api/v3/")) return renderer.fetch(request, env, ctx)
    try {
      const { status, body } = await handleV3(request, env, {
        local: ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname),
        waitUntil: (task) => ctx.waitUntil(task),
      })
      return json(body, status)
    } catch (error) {
      if (error instanceof Invalid) return json({ error: error.message, code: "bad_request" }, 400)
      if (error instanceof NotFound) return json({ error: error.message, code: "not_found" }, 404)
      console.error(error)
      return json(
        { error: "The index could not answer. Try again in a moment.", code: "internal" },
        500,
      )
    }
  },
  scheduled(_event: unknown, env: IndexEnv, ctx: Context) {
    if (import.meta.env.MODE === "design-review") return
    ctx.waitUntil(indexRun(env))
  },
}
