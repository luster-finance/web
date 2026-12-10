import bootstrap from "../../../analytics/frame.ts?worker&url"

export function GET() {
  return new Response(
    `<!doctype html><meta charset="utf-8"><title>Luster</title><meta name="analytics-parent" content="https://testnet.luster.finance"><script defer src="${bootstrap}"></script>`,
    {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "X-Robots-Tag": "noindex, nofollow",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy":
          "default-src 'none'; base-uri 'none'; frame-ancestors https://testnet.luster.finance; form-action 'none'; script-src 'self' https://www.googletagmanager.com; connect-src https://www.google-analytics.com https://region1.google-analytics.com; img-src https://www.google-analytics.com https://region1.google-analytics.com",
      },
    },
  )
}
