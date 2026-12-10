import renderer from "vinext/server/fetch-handler"
export * from "vinext/server/fetch-handler"
import { json } from "./index"
import { handleV3, Invalid, NotFound, indexRun } from "./v3/api"
import type { IndexEnv } from "./v3/types"

interface Context {
  waitUntil(task: Promise<unknown>): void
}
export default {
  ...renderer,
  async fetch(request: Request & { cf?: { country?: string } }, env: IndexEnv, ctx: Context) {
    const url = new URL(request.url)
    const path = url.pathname
    if (path.startsWith("/_next/static/") && path.endsWith(".map"))
      return new Response(null, { status: 404 })
    if (path === "/" || ["/profile", "/trade-demo"].includes(path.replace(/\/$/, ""))) {
      const pageRequest = new Request(request)
      if (request.cf?.country) pageRequest.headers.set("cf-ipcountry", request.cf.country)
      pageRequest.headers.set("x-luster-url-language", url.searchParams.get("lang") ?? "")
      const page = await renderer.fetch(pageRequest, env, ctx)
      const response = new Response(page.body, page)
      response.headers.set("Cache-Control", "private, no-store")
      response.headers.append("Vary", "Accept-Language, Cookie, CF-IPCountry")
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
    ctx.waitUntil(
      indexRun(env).catch((error) => console.error("scheduled index run failed", error)),
    )
  },
}
