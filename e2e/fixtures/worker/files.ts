import { execFileSync } from "node:child_process"
import { cp, readFile, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"

/** Where a test Worker lists the outside addresses it asked for, and forgets them. */
export const outboundPath = "/api/e2e/outbound"
/** Whether the copied Worker is serving requests. This leaves its outside addresses in place. */
export const readyPath = "/api/e2e/ready"

/** Copies the built Worker into `dir` and returns its Wrangler config, ready to change and save there. */
export async function copyWorker(dir: string) {
  await cp("dist/server", dir, {
    recursive: true,
    filter: (path) => !path.includes("/.wrangler"),
  })
  const config = JSON.parse(await readFile(join(dir, "wrangler.json"), "utf8"))
  config.assets.directory = resolve("dist/client")
  for (const database of config.d1_databases ?? []) database.migrations_dir = resolve("migrations")
  // The harness cannot start a Worker bound to one outside it. A test that needs the settler adds its own.
  config.services = []
  return config
}

export type WorkerData = {
  /** False makes the publisher of the exchange rates fail. */
  fxAvailable?: boolean
  /** True starts with an empty index whose RPC refuses every read. */
  emptyIndex?: boolean
}

/**
 * Gives a copied Worker fixed data and no way out. The index holds a chain made for the tests, the exchange rates and
 * the visitor's country never change, and any other outside request fails and is listed at `outboundPath`.
 */
export async function closeWorker(
  dir: string,
  // oxlint-disable-next-line typescript/no-explicit-any -- Wrangler's own JSON, as JSON.parse returns it.
  config: any,
  { fxAvailable = true, emptyIndex = false }: WorkerData = {},
) {
  config.main = "test-entry.js"
  let chain = "null"
  const rpcValue = emptyIndex ? crypto.randomUUID() : ""
  if (config.d1_databases?.length) {
    config.vars.V3_RPC_URLS = rpcValue
      ? `https://offline.quiknode.pro/${rpcValue}/`
      : "https://chain.invalid/"
    if (!emptyIndex) {
      const migrations = join(dir, "test-migrations")
      await cp("migrations", migrations, { recursive: true })
      execFileSync("bun", ["e2e/fixtures/worker/index-seed.ts", migrations])
      chain = await readFile(join(migrations, "chain.json"), "utf8")
      config.d1_databases[0].migrations_dir = migrations
    }
  }
  await writeFile(join(dir, "test-outbound.js"), outbound(chain, fxAvailable, rpcValue))
  await writeFile(join(dir, "test-entry.js"), entry)
  const path = join(dir, "wrangler.json")
  await writeFile(path, JSON.stringify(config))
  return path
}

// The app is imported after this module, so everything it loads finds this `fetch`.
const outbound = (chain: string, fxAvailable: boolean, rpcValue: string) => `
const chain = ${chain}
export const offlineRead = { authenticated: null }
export const reached = []
const answers = {
  "api.frankfurter.dev"() {
    const date = new Date().toISOString().slice(0, 10)
    const rows = Object.entries({ USD: 1.1, JPY: 200, CNY: 8, KRW: 1500 })
      .map(([quote, rate]) => ({ date, base: "EUR", quote, rate }))
    return ${fxAvailable ? "Response.json(rows)" : "new Response(null, { status: 503 })"}
  },
  "offline.quiknode.pro"(request) {
    offlineRead.authenticated = request.url === "https://offline.quiknode.pro/" &&
      request.headers.get("x-token") === ${JSON.stringify(rpcValue)}
    return new Response(null, { status: offlineRead.authenticated ? 503 : 401 })
  },
  async "chain.invalid"(request) {
    const { id, method } = await request.json()
    if (!Object.hasOwn(chain, method)) throw new Error("The test chain has no " + method)
    return Response.json({ jsonrpc: "2.0", id, result: chain[method] })
  },
}
globalThis.fetch = async (target, init) => {
  const request = new Request(target, init)
  const { hostname, origin } = new URL(request.url)
  if (Object.hasOwn(answers, hostname)) return answers[hostname](request)
  reached.push(origin)
  throw new TypeError("A test Worker cannot reach " + origin)
}
`

const entry = `
import { offlineRead, reached } from "./test-outbound.js"
import app from "./index.js"
export * from "./index.js"
export default { ...app, async fetch(request, env, ctx) {
  const path = new URL(request.url).pathname
  if (path === "${readyPath}") return new Response(null, { status: 204 })
  if (path === "${outboundPath}") return Response.json(reached.splice(0))
  const cf = { ...request.cf, country: "JP" }
  const original = await app.fetch(new Request(request, { cf }), env, ctx)
  if (offlineRead.authenticated === null) return original
  const response = new Response(original.body, original)
  response.headers.set("x-test-rpc-authenticated", String(offlineRead.authenticated))
  return response
} }
`
