import { missingEndpoint } from "../worker/index"
import { locales } from "./i18n/preferences"
import { redirectTarget } from "./routes"

// Static-site deep links accepted GET and HEAD. API methods retain their JSON error contract.
export function proxy(request: Request) {
  const url = new URL(request.url)
  const { pathname } = url
  if (pathname === "/api/") return missingEndpoint()
  if (pathname.startsWith("/api/")) return
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405 })
  }
  // Retired pages (/draw, /pay, /coins, /portfolio, /activity, /shop, /demo) moved into Market and Profile.
  const target = redirectTarget(pathname)
  if (target) {
    const to = new URL(target, url)
    const signer = url.searchParams.get("signer")
    const locale = locales.find((l) => l === url.searchParams.get("lang"))
    if (locale) to.searchParams.set("lang", locale)
    if (signer) to.searchParams.set("signer", signer)
    return new Response(null, {
      status: 301,
      headers: { location: to.pathname + to.search, "cache-control": "public, max-age=3600" },
    })
  }
}
