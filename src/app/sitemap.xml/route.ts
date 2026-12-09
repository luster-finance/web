import { ORIGIN, SIZE, coinPath } from "../../inventory/v3"

export function GET() {
  const paths = [
    "/",
    "/draw",
    "/pay",
    "/coins",
    "/portfolio",
    "/activity",
    ...Array.from({ length: SIZE }, (_, i) => coinPath(i + 1)),
  ]
  return new Response(
    '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      paths.map((path) => "<url><loc>" + ORIGIN + path + "</loc></url>").join("") +
      "</urlset>",
    {
      headers: {
        "content-type": "application/xml; charset=utf-8",
        "cache-control": "public, max-age=3600",
      },
    },
  )
}
