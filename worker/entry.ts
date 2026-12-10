import renderer from "vinext/server/fetch-handler"
export * from "vinext/server/fetch-handler"
import { json } from "./index"
import { indexerFrom, tradingProgram, type LiveEnv } from "./live/env"
import { handleStream } from "./live/stream"
import { handleMarket } from "./market/api"
import { handleV3, Invalid, NotFound, indexRun, v3Config } from "./v3/api"
import { addresses } from "./v3/indexer"
import { handleLiveV3 } from "./v3/live"

interface Context {
  waitUntil(task: Promise<unknown>): void
}
export default {
  ...renderer,
  async fetch(request: Request & { cf?: { country?: string } }, env: LiveEnv, ctx: Context) {
    const url = new URL(request.url)
    const path = url.pathname
    if (
      path === "/" ||
      path.replace(/\/$/, "") === "/trade-demo" ||
      path.replace(/\/$/, "") === "/profile"
    ) {
      const pageRequest = new Request(request)
      if (request.cf?.country) pageRequest.headers.set("cf-ipcountry", request.cf.country)
      pageRequest.headers.set("x-luster-url-language", url.searchParams.get("lang") ?? "")
      const page = await renderer.fetch(pageRequest, env, ctx)
      const response = new Response(page.body, page)
      response.headers.set("Cache-Control", "private, no-store")
      response.headers.append("Vary", "Accept-Language, Cookie, CF-IPCountry")
      return response
    }
    const index = path.startsWith("/api/v3/")
    const market = path.startsWith("/api/market/")
    if (!index && !market && path !== "/api/live/stream") return renderer.fetch(request, env, ctx)
    try {
      // With an indexer configured, the same read API is answered from it and the live feed opens.
      const indexer = indexerFrom(env)
      if (!index) {
        if (!indexer)
          return json({ error: "Not enabled on this deployment.", code: "disabled" }, 404)
        if (!market) return await handleStream(request, indexer)
        // Reads work whenever the indexer does; the answer carries a trading policy only when trading is on.
        const { status, body } = await handleMarket(
          request,
          indexer,
          await addresses(v3Config(env)),
          tradingProgram(env),
        )
        return json(body, status)
      }
      const { status, body } = indexer
        ? await handleLiveV3(request, indexer, await addresses(v3Config(env)), {
            trading: !!tradingProgram(env),
            machine: env.INDEXER_MACHINE_ID,
            rpc: v3Config(env).rpc,
          })
        : await handleV3(request, env, {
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
  scheduled(_event: unknown, env: LiveEnv, ctx: Context) {
    // The indexer follows the chain itself; the D1 index only runs while it is the read path.
    if (env.INDEXER_URL) return
    ctx.waitUntil(
      indexRun(env).catch((error) => console.error("scheduled index run failed", error)),
    )
  },
}
