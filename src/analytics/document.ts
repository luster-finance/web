export function frameDocument(parentOrigin: string, scriptPath: string) {
  return new Response(
    `<!doctype html><meta charset="utf-8"><title>Luster</title><meta name="analytics-parent" content="${parentOrigin}"><script defer src="${scriptPath}"></script>`,
    {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Robots-Tag": "noindex, nofollow",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": `default-src 'none'; base-uri 'none'; frame-ancestors ${parentOrigin}; form-action 'none'; script-src 'self' https://www.googletagmanager.com; connect-src https://www.google-analytics.com https://region1.google-analytics.com; img-src https://www.google-analytics.com https://region1.google-analytics.com`,
      },
    },
  )
}
