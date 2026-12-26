// Serves the built Worker to the browser tests: the same bundle as `bun run start`, with fixed data and no way out.
//   node e2e/serve.ts --port 5179
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"

import { cloudflare } from "@cloudflare/vite-plugin"
import { preview } from "vite"

import { closeWorker, copyWorker } from "./fixtures/worker/files.ts"

const { values } = parseArgs({ options: { port: { type: "string", default: "5179" } } })

// A root of its own keeps the local database of `bun run start` out of the tests.
const root = await realpath(await mkdtemp(join(tmpdir(), "luster-e2e-")))
process.on("exit", () => execFileSync("rm", ["-rf", root]))
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(0))

const worker = join(root, "worker")
const configPath = await closeWorker(worker, await copyWorker(worker))
await mkdir(join(root, ".wrangler/deploy"), { recursive: true })
await writeFile(
  join(root, ".wrangler/deploy/config.json"),
  JSON.stringify({ configPath, auxiliaryWorkers: [] }),
)

const database = (JSON.parse(await readFile(configPath, "utf8")) as { d1_databases?: unknown[] })
  .d1_databases
if (database?.length)
  // The step of a deploy, as `bun run start` takes it. A failure prints its reason and no server starts.
  execFileSync(
    "bun",
    ["scripts/prepare-index.ts", "--local", "--config", configPath].concat(
      "--persist-to",
      join(root, ".wrangler/state"),
    ),
    { stdio: ["ignore", "ignore", "inherit"] },
  )

const server = await preview({
  root,
  configFile: false,
  plugins: [cloudflare()],
  preview: { host: "127.0.0.1", port: Number(values.port), strictPort: true },
})
server.printUrls()
