export const loopback = ["127.0.0.1", "localhost", "[::1]"]

const http = (url: URL) => url.protocol === "http:" || url.protocol === "https:"
const redirects = [301, 302, 303, 307, 308]

/** Checks each hop of a test's own HTTP fetch before Node sends it. */
export function insideFetch(fetch: typeof globalThis.fetch, reached: string[]): typeof fetch {
  const check = (url: URL) => {
    if (!http(url) || loopback.includes(url.hostname)) return
    reached.push(url.origin + url.pathname)
    throw new TypeError(`A test cannot reach ${url.origin}`)
  }
  return (async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    check(url)
    const redirect = init?.redirect ?? (input instanceof Request ? input.redirect : "follow")
    if (!http(url) || redirect !== "follow") return fetch(input, init)

    let request = new Request(input, init)
    for (let hops = 0; ; hops++) {
      const response = await fetch(request, { redirect: "manual" })
      const location = response.headers.get("location")
      if (location === null || !redirects.includes(response.status)) return response
      await response.body?.cancel().catch(() => {})
      const next = new URL(location, request.url)
      check(next)
      if (hops === 20 || !http(next) || !["GET", "HEAD"].includes(request.method))
        throw new TypeError(`Handle this ${request.method} redirect explicitly in the test`)
      const forwarded = new Request(next, request)
      if (next.origin !== new URL(request.url).origin)
        for (const header of ["authorization", "proxy-authorization", "cookie", "host"])
          forwarded.headers.delete(header)
      request = forwarded
    }
  }) as typeof fetch
}
