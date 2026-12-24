import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { test as base } from "@playwright/test"
import { createTestHarness, type TestHarness } from "wrangler"

/** Copies the built Worker into `dir` and returns its Wrangler config, ready to change and save there. */
export async function copyWorker(dir: string) {
  await cp("dist/server", dir, {
    recursive: true,
    filter: (path) => !path.includes("/.wrangler"),
  })
  const config = JSON.parse(await readFile(join(dir, "wrangler.json"), "utf8"))
  config.assets.directory = resolve("dist/client")
  config.d1_databases[0].migrations_dir = resolve("migrations")
  // The harness cannot start a Worker bound to one outside it. A test that needs the settler adds its own.
  config.services = []
  return config
}

// Run the built Worker with a deterministic country and upstream. The production bundle and its
// payment/config handlers are the same ones served by the route tests.
export const displayTest = base.extend<{
  fxAvailable: boolean
  emptyIndex: boolean
  displayTarget: { url: string; harness?: TestHarness }
  displayURL: string
}>({
  fxAvailable: [true, { option: true }],
  emptyIndex: [false, { option: true }],
  displayURL: async ({ displayTarget }, use) => use(displayTarget.url),
  displayTarget: async ({ fxAvailable, emptyIndex }, use) => {
    if (process.env.DEMO_PREVIEW_URL && !emptyIndex && fxAvailable) {
      await use({ url: process.env.DEMO_PREVIEW_URL })
      return
    }
    const dir = await mkdtemp(join(tmpdir(), "luster-display-"))
    const configPath = join(dir, "test.json")
    const server = createTestHarness({ workers: [{ configPath }] })
    try {
      const config = await copyWorker(dir)
      config.main = "test-entry.js"
      if (emptyIndex) config.vars.V3_RPC_URLS = "https://offline.quiknode.pro/test-token"
      await writeFile(configPath, JSON.stringify(config))
      await writeFile(
        join(dir, "test-entry.js"),
        `import { offlineRead } from "./test-rates.js"
import app from "./index.js"
export * from "./index.js"
export default { ...app, async fetch(req,env,ctx) {
  const original = await app.fetch(new Request(req,{ cf:{...req.cf,country:"JP"} }),env,ctx)
  if (offlineRead.authenticated === null) return original
  const response = new Response(original.body, original)
  response.headers.set("x-test-rpc-authenticated", String(offlineRead.authenticated))
  return response
}}`,
      )
      await writeFile(
        join(dir, "test-rates.js"),
        `export const offlineRead={authenticated:null}
const live=globalThis.fetch
globalThis.fetch=async(target,init)=>{
 const url=new URL(typeof target==="string" || target instanceof URL ? target : target.url)
 if(url.hostname==="offline.quiknode.pro"){
   const req=new Request(target,init)
   offlineRead.authenticated=req.headers.get("x-token")==="test-token"
   return new Response(null,{status:offlineRead.authenticated?503:401})
 }
 if(url.hostname!=="api.frankfurter.dev") return live.call(globalThis,target,init)
 const date=new Date().toISOString().slice(0,10)
 const rows=Object.entries({USD:1.1,JPY:200,CNY:8,KRW:1500}).map(([quote,rate])=>({date,base:"EUR",quote,rate}))
 return Promise.resolve(${fxAvailable ? "Response.json(rows)" : "new Response(null,{status:503})"})
}`,
      )
      const { url } = await server.listen()
      await server.getWorker().applyD1Migrations("INDEX_DB")
      await use({ url: url.origin, harness: server })
    } finally {
      await server.close()
      await rm(dir, { recursive: true, force: true })
    }
  },
})
