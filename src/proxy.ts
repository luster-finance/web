import { missingEndpoint } from "../worker/index"

// Static-site deep links accepted GET and HEAD. API methods retain their JSON error contract.
export function proxy(request: Request) {
  const { pathname } = new URL(request.url)
  if (pathname === "/api/") return missingEndpoint()
  if (!pathname.startsWith("/api/") && request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405 })
  }
}
