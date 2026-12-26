// The `test` of every browser test that CI requires. It fails a test whose page or Worker reaches an outside address,
// so a result never depends on Devnet, a live API or another service. A request answered by `page.route` stays inside.
import { execFileSync } from "node:child_process"
import { createServer } from "node:http"
import { createServer as createSecureServer } from "node:https"
import type { AddressInfo, Socket } from "node:net"
import { text } from "node:stream/consumers"

import { test as base } from "@playwright/test"

import { outboundPath } from "./fixtures/worker/files.ts"
import { answer } from "./outside"

const loopback = ["127.0.0.1", "localhost", "[::1]"]
/** A run against a deployed site reads that site's data on purpose. Such a run is never part of the required checks. */
const deployed = ["BASE_URL", "DESIGN_REVIEW_URL", "PR_PREVIEW_URL", "DEMO_PREVIEW_URL"].some(
  (name) => process.env[name] && !loopback.includes(new URL(process.env[name]).hostname),
)

type Outbound = { proxy: string; reached: string[]; previous: string }

/** Fails when the page, or the test Worker at `origin`, asked for an outside address since the last check. */
export async function checkOutside(origin: string, when: string, page: string[] = []) {
  const response = await fetch(origin + outboundPath)
  // A server started with `bun run start` has no such list. The required checks start e2e/serve.ts.
  const worker = response.ok ? ((await response.json()) as string[]) : []
  const reached = Object.entries({ "The page": page, "The Worker": worker })
    .filter(([, addresses]) => addresses.length)
    .map(
      ([source, addresses]) =>
        `${source} reached outside addresses ${when}: ${[...new Set(addresses)].join(", ")}.`,
    )
  if (reached.length)
    throw new Error(
      [...reached, "Answer them with fixed data (see docs/TECHNOLOGY.md)."].join("\n"),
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

export const test = base.extend<{ insideOnly: void }, { outbound: Outbound }>({
  outbound: [
    // oxlint-disable-next-line eslint/no-empty-pattern -- Playwright reads the fixtures from this pattern.
    async ({}, use) => {
      const reached: string[] = []
      const refuse = (address: string) => void reached.push(address)
      const outside = createSecureServer(certificate(), async (request, response) => {
        const url = new URL(`https://${request.headers.host}${request.url}`)
        const body = await text(request)
        const headers = {
          "access-control-allow-origin": request.headers.origin ?? "*",
          "access-control-allow-credentials": "true",
          "access-control-allow-headers": request.headers["access-control-request-headers"] ?? "*",
          "access-control-allow-methods": "GET, POST, OPTIONS",
        }
        if (request.method === "OPTIONS") return response.writeHead(204, headers).end()
        const found = answer(request.method!, url, body)
        if (found)
          return response.writeHead(200, { ...headers, "content-type": found.type }).end(found.body)
        refuse(`${request.method} ${url.origin}${url.pathname} ${body.slice(0, 200)}`.trim())
        response.writeHead(502, headers).end()
      })
      // The browser sends every request here except those to this machine.
      const proxy = createServer((request, response) => {
        refuse(`${request.method} ${request.url}`)
        response.writeHead(502).end()
      }).on("connect", (_request, client: Socket) => {
        client.on("error", () => {})
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n")
        outside.emit("connection", client)
      })
      await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve))
      const { port } = proxy.address() as AddressInfo
      await use({ proxy: `http://127.0.0.1:${port}`, reached, previous: "" })
      outside.closeAllConnections()
      proxy.closeAllConnections()
      proxy.close()
    },
    { scope: "worker" },
  ],
  proxy: async ({ outbound, proxy }, use) =>
    use(deployed ? proxy : { server: outbound.proxy, bypass: loopback.join() }),
  ignoreHTTPSErrors: async ({ ignoreHTTPSErrors }, use) => use(ignoreHTTPSErrors || !deployed),
  insideOnly: [
    async ({ outbound, baseURL }, use, { title }) => {
      if (deployed) return use()
      // An index update can outlive the test whose read started it.
      const { previous } = outbound
      await checkOutside(baseURL!, previous ? `after "${previous}"` : `before "${title}"`)
      await use()
      outbound.previous = title
      await checkOutside(baseURL!, `during "${title}"`, outbound.reached.splice(0))
    },
    { auto: true },
  ],
})
