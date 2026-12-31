import application from "../../worker/entry"
import { json } from "../../worker/index"
import { setPageHeaders } from "../../worker/response-headers"
import { designRequest } from "../design-review/worker"
import { packIndex } from "./pack-conditions"
import { purchaseList } from "./purchase-list"

export * from "../../worker/entry"

type PreviewEnv = {
  ASSETS?: { fetch(request: Request): Promise<Response> }
  PREVIEW_VERSION?: { id: string }
  PREVIEW_HEAD_SHA?: string
}

export default {
  async fetch(
    request: Request,
    env: PreviewEnv,
    context: { waitUntil(task: Promise<unknown>): void },
  ) {
    const { pathname, searchParams } = new URL(request.url)
    // The sample wallet's balance. It is a fixture, but JSON-RPC reads are POST requests.
    if (pathname === "/api/design-rpc") {
      const fee = searchParams.get("fee")
      if (fee === "loading" || fee === "unavailable") {
        const { method } = (await request.clone().json()) as { method: string }
        if (method === "getMinimumBalanceForRentExemption") {
          if (fee === "unavailable") return json({ error: "Sample read failure" }, 503)
          await new Promise((resolve) => setTimeout(resolve, 4_000))
        }
      }
      const fixture = await designRequest(request, { includeActivityScenarios: false })
      if (fixture) return fixture
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return json({ error: "PR previews are read-only." }, 405)
    }
    if (pathname === "/__pr-preview")
      return json({
        sha: env.PREVIEW_HEAD_SHA ?? null,
        version: env.PREVIEW_VERSION?.id ?? null,
      })
    if (pathname === "/purchase-review") {
      const response = new Response(request.method === "HEAD" ? null : purchaseList(), {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "X-Robots-Tag": "noindex",
          "Content-Security-Policy":
            "connect-src 'none'; form-action 'none'; frame-ancestors 'none'",
        },
      })
      setPageHeaders(response.headers)
      return response
    }
    if (/^\/api\/v3\/(?:inventory|events|assets\/\d{1,3})$/.test(pathname)) {
      const source = URL.parse(request.headers.get("Referer") ?? "")
      if (
        pathname === "/api/v3/events" &&
        source?.origin === new URL(request.url).origin &&
        source.searchParams.get("review") === "pack-index-first"
      )
        return json(packIndex())
      const fixture = await designRequest(request, { includeActivityScenarios: false })
      if (fixture) return fixture
    }
    if (pathname.startsWith("/api/")) {
      return json({ error: "This API is disabled in PR previews." }, 404)
    }
    const pageRequest = new Request(request)
    pageRequest.headers.set(
      "x-luster-preview-rent-return",
      searchParams.get("rent") === "returned" ? "1" : "0",
    )
    const response = await application.fetch(pageRequest, { ASSETS: env.ASSETS }, context)
    if (!response.headers.get("Content-Type")?.includes("text/html")) return response
    const page = new Response(response.body, response)
    if (pathname.replace(/\/$/, "") !== "/analytics/frame")
      page.headers.set("X-Robots-Tag", "noindex")
    page.headers.append("Content-Security-Policy", "connect-src 'self'; form-action 'none'")
    return page
  },
}
