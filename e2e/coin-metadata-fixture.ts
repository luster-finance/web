import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

import { unstable_startWorker } from "wrangler"

import { catalogPath, type CatalogNetwork } from "../src/inventory/physical"
import { photoRevision, syntheticRelease } from "../tests/fixtures/coin-metadata/fixture"

async function freePort() {
  const server = createServer()
  return new Promise<number>((resolvePort, reject) => {
    server.on("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      server.close(() => {
        if (address && typeof address !== "string") resolvePort(address.port)
        else reject(new Error("Could not allocate a loopback port"))
      })
    })
  })
}

export async function startCatalogFixture(
  mode:
    | "healthy"
    | "wrong-network"
    | "missing-source"
    | "missing-media"
    | "photo-original"
    | "photo-corrected",
  port?: number,
) {
  port ??= await freePort()
  const origin = `http://127.0.0.1:${port}`
  const directory = mkdtempSync(join(tmpdir(), "luster-coin-metadata-"))
  const client = join(directory, "client")
  const config = join(directory, "wrangler.json")
  const { catalog, images } =
    mode === "photo-original" || mode === "photo-corrected"
      ? photoRevision(origin, mode)
      : syntheticRelease(origin)

  try {
    const write = (path: string, bytes: string | Buffer) => {
      const file = resolve(client, "." + path)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, bytes)
    }
    mkdirSync(client)
    if (mode !== "missing-source") write(catalogPath, JSON.stringify(catalog))
    if (mode !== "missing-media") for (const [path, bytes] of images) write(path, bytes)
    const network: CatalogNetwork = mode === "wrong-network" ? "devnet" : "mainnet"
    writeFileSync(
      config,
      JSON.stringify({
        name: "luster-local-coin-metadata",
        main: resolve("dist/server/index.js"),
        compatibility_date: "2026-12-01",
        compatibility_flags: ["nodejs_compat"],
        no_bundle: true,
        rules: [{ type: "ESModule", globs: ["**/*.js"], fallthrough: true }],
        find_additional_modules: true,
        assets: {
          directory: client,
          binding: "ASSETS",
          html_handling: "none",
          run_worker_first: true,
        },
        vars: { COIN_METADATA_NETWORK: network, COIN_METADATA_ORIGIN: origin },
      }),
    )
    const worker = await unstable_startWorker({
      config,
      dev: { server: { hostname: "127.0.0.1", port }, persist: false, logLevel: "error" },
    })
    try {
      await worker.ready
    } catch (error) {
      await worker.dispose()
      throw error
    }
    return {
      origin,
      close: async () => {
        try {
          await worker.dispose()
        } finally {
          rmSync(directory, { recursive: true, force: true })
        }
      },
    }
  } catch (error) {
    rmSync(directory, { recursive: true, force: true })
    throw error
  }
}
