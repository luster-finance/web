// The `test` of every browser test that CI requires. It fails a test whose page, Worker or own code reaches an outside
// address, so a result never depends on Devnet, a live API or another service. A request answered by `page.route`
// stays inside. docs/TECHNOLOGY.md lists what this does not see.
import { execFileSync } from "node:child_process"
import { createServer } from "node:http"
import { createServer as createSecureServer } from "node:https"
import type { AddressInfo, Socket } from "node:net"
import { text } from "node:stream/consumers"

import { test as base } from "@playwright/test"

import { outboundPath } from "./fixtures/worker/files.ts"
import { insideFetch, loopback } from "./inside-fetch"
import { answer, answers } from "./outside"

const previewURLs = ["DESIGN_REVIEW_URL", "PR_PREVIEW_URL", "DEMO_PREVIEW_URL"].flatMap((name) => {
  const url = process.env[name]
  return url ? [url] : []
})
/** A run against a deployed site reads that site's data on purpose. Such a run is never part of the required checks. */
const deployed = [process.env.BASE_URL, ...previewURLs].some(
  (url) => url && !loopback.includes(new URL(url).hostname),
)

/**
 * Connections that a browser opens for itself, with no page asking. They stay closed like any other, but only a request
 * through them fails a test. Add one only after a run showed it.
 */
const ownConnections: Record<string, Record<string, string>> = {
  chromium: {
    "accounts.google.com": "A full Chromium profile looks for a signed-in Google account.",
    "content-autofill.googleapis.com": "Branded Chrome asks what it could fill in a page's fields.",
  },
}

type Reached = { page: string[]; code: string[] }
type Outbound = {
  proxy: string
  reached: Reached
  previous: string
  ended: boolean
  origins: Set<string>
}

/** Fails when the page, the test's code or any listed test Worker asked for an outside address since the last check. */
export async function checkOutside(
  origins: string | ReadonlySet<string>,
  when: string,
  traffic: Reached = { page: [], code: [] },
) {
  const worker = (
    await Promise.all(
      Array.from(typeof origins === "string" ? [origins] : origins, async (origin) => {
        const response = await fetch(new URL(outboundPath, origin))
        // A server started with `bun run start` has no such list. The required checks start e2e/serve.ts.
        return response.ok ? ((await response.json()) as string[]) : []
      }),
    )
  ).flat()
  const { page, code } = drain(traffic)
  const reached = Object.entries({
    "The page": page,
    "The Worker": worker,
    "The test's code": code,
  })
    .filter(([, addresses]) => addresses.length)
    .map(
      ([source, addresses]) =>
        `${source} reached outside addresses ${when}: ${[...new Set(addresses)].join(", ")}.`,
    )
  if (reached.length)
    throw new Error(
      [
        ...reached,
        "Answer them with fixed data (see docs/TECHNOLOGY.md).",
        "If the browser itself opened a connection and no page asked, add the host and the reason to ownConnections in e2e/test.ts.",
      ].join("\n"),
    )
}

/** A key and certificate for this run only. The test browser accepts any certificate. */
function certificate() {
  const pem = execFileSync(
    "openssl",
    [
      ..."req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 2".split(" "),
      ..."-subj /CN=outside.invalid -keyout - -out -".split(" "),
    ],
    { stdio: ["ignore", "pipe", "ignore"] },
  )
  return { key: pem, cert: pem }
}

const drain = ({ page, code }: Reached): Reached => ({ page: page.splice(0), code: code.splice(0) })

export const test = base.extend<{ insideOnly: void }, { outbound: Outbound }>({
  outbound: [
    async ({ browserName }, use) => {
      const reached: Reached = { page: [], code: [] }
      const origins = new Set(deployed ? [] : previewURLs.map((url) => new URL(url).origin))
      const outbound: Outbound = { proxy: "", reached, previous: "", ended: false, origins }
      const refuse = (address: string) => void reached.page.push(address)
      const connection = (host: string) => `a connection to ${host}`
      const outside = createSecureServer(certificate(), async (request, response) => {
        const url = new URL(`https://${request.headers.host}${request.url}`)
        const body = await text(request).catch(() => null)
        if (body === null) {
          // A page can close before the proxy has the whole request.
          response.destroy()
          return
        }
        const headers = {
          "access-control-allow-origin": request.headers.origin ?? "*",
          "access-control-allow-credentials": "true",
          "access-control-allow-headers": request.headers["access-control-request-headers"] ?? "*",
          "access-control-allow-methods": "GET, POST",
        }
        const preflight = request.method === "OPTIONS"
        const requested = request.headers["access-control-request-method"]
        if (
          preflight &&
          Object.hasOwn(answers, url.host) &&
          (requested === "GET" || requested === "POST")
        )
          return response.writeHead(204, headers).end()
        const found = answer(request.method!, url, body)
        if (found)
          return response.writeHead(200, { ...headers, "content-type": found.type }).end(found.body)
        // Closing a page lets go of the requests that `page.route` was still answering, so they arrive here.
        if (outbound.ended && !preflight && Object.hasOwn(answers, url.host))
          return response.writeHead(502, headers).end()
        // The request says more than its connections did.
        reached.page = reached.page.filter((address) => address !== connection(url.host))
        const detail = preflight && requested ? ` (preflight for ${requested})` : ""
        refuse(
          `${request.method} ${url.origin}${url.pathname}${detail} ${body.slice(0, 200)}`.trim(),
        )
        response.writeHead(502, headers).end()
      })
      // The browser sends every request here except those to this machine.
      const proxy = createServer((request, response) => {
        refuse(`${request.method} ${request.url}`)
        response.writeHead(502).end()
      }).on("connect", ({ url: target }, client: Socket) => {
        // Recorded here because a page that refuses the certificate below, or speaks no TLS, sends no request.
        const { host } = new URL(`https://${target}`)
        if (!Object.hasOwn(answers, host) && !ownConnections[browserName]?.[host])
          refuse(connection(host))
        client.on("error", () => {})
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n")
        outside.emit("connection", client)
      })
      await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve))
      outbound.proxy = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`
      // The proxy does not carry what the test itself fetches.
      const { fetch } = globalThis
      if (!deployed) globalThis.fetch = insideFetch(fetch, reached.code)
      try {
        await use(outbound)
        if (!deployed && outbound.previous)
          await checkOutside(origins, `after "${outbound.previous}"`, reached)
      } finally {
        globalThis.fetch = fetch
        outside.closeAllConnections()
        proxy.closeAllConnections()
        proxy.close()
      }
    },
    // Before any hook of a file, so a fetch there is refused too.
    { scope: "worker", auto: true },
  ],
  proxy: async ({ outbound, proxy }, use) =>
    use(deployed ? proxy : { server: outbound.proxy, bypass: loopback.join() }),
  ignoreHTTPSErrors: async ({ ignoreHTTPSErrors }, use) => use(ignoreHTTPSErrors || !deployed),
  insideOnly: [
    async ({ outbound, baseURL, context }, use, { title }) => {
      void context // Named so that its pages close after `ended` is set.
      if (deployed) return use()
      // An index update can outlive the test whose read started it.
      const { previous, reached, origins } = outbound
      origins.add(new URL(baseURL!).origin)
      const when = `${previous && `after "${previous}" and `}before "${title}"`
      await checkOutside(origins, when, reached)
      outbound.ended = false
      await use()
      outbound.ended = true
      outbound.previous = title
      await checkOutside(origins, `during "${title}"`, reached)
    },
    { auto: true },
  ],
})
