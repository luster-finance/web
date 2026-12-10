import bootstrap from "../../../analytics/frame.ts?worker&url"

export function GET() {
  return new Response(
    `<!doctype html><meta charset="utf-8"><title>Luster</title><script defer src="${bootstrap}"></script>`,
    {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy":
          "default-src 'none'; base-uri 'none'; frame-ancestors 'self'; form-action 'none'; script-src 'self' https://www.googletagmanager.com; connect-src https://www.google-analytics.com https://region1.google-analytics.com; img-src https://www.google-analytics.com https://region1.google-analytics.com",
      },
    },
  )
}
