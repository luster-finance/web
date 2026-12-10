import { frameDocument } from "../src/analytics/document"

declare const FRAME_PARENT: string
declare const FRAME_PATH: string
declare const FRAME_SCRIPT: string

export default {
  fetch(request: Request) {
    const url = new URL(request.url)
    if (url.search || !["/analytics/frame", FRAME_PATH].includes(url.pathname))
      return new Response(null, { status: 404 })
    if (request.method !== "GET" && request.method !== "HEAD")
      return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } })
    const response =
      url.pathname === "/analytics/frame"
        ? frameDocument(FRAME_PARENT, FRAME_PATH)
        : new Response(FRAME_SCRIPT, {
            headers: {
              "Content-Type": "text/javascript; charset=utf-8",
              "Cache-Control": "public, max-age=31536000, immutable",
              "X-Content-Type-Options": "nosniff",
              "Referrer-Policy": "no-referrer",
            },
          })
    return request.method === "HEAD" ? new Response(null, response) : response
  },
}
