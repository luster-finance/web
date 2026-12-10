import { ORIGIN } from "../../inventory/v3"
import { pages } from "../../routes"

export function GET() {
  return new Response(
    '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      Object.keys(pages)
        .map((path) => "<url><loc>" + ORIGIN + path + "</loc></url>")
        .join("") +
      "</urlset>",
    {
      headers: {
        "content-type": "application/xml; charset=utf-8",
        "cache-control": "public, max-age=3600",
      },
    },
  )
}
