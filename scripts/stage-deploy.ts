import { createHash } from "node:crypto"
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { dirname, join, relative, resolve } from "node:path"

import { releaseId } from "../src/client-errors/event.ts"
import { staticAssetMiss, staticAssetPrefix } from "../worker/static-assets"
import { bridgeHeader, bridgeProbePath } from "./release/observer"

const staticPath = "client/_next/static"
// Vite emits content-hashed files and Vinext namespaces its manifests by build ID.
const buildAsset =
  /^(?:(?:chunks\/[\w-]{8}|workers\/[\w-]+-[\w-]{8})\.js|css\/[\w-]{8}\.css|media\/[\w-]+\.[\w-]{8}\.m4a|[\da-f-]{36}\/_\w+Manifest\.js)$/

export function wrapBridge(rollout?: string) {
  return `import previous from "./index.js"
export * from "./index.js"
export default {
  ...previous,
  fetch(request, env, ctx) {
    const path = new URL(request.url).pathname
    ${
      rollout
        ? `if (path === ${JSON.stringify(bridgeProbePath)}) {
      return new Response(${JSON.stringify(rollout)}, {
        headers: ${JSON.stringify({ "cache-control": "no-store", [bridgeHeader]: rollout })}
      })
    }`
        : ""
    }
    if (path.startsWith(${JSON.stringify(staticAssetPrefix)})) {
      return new Response(null, ${JSON.stringify({
        ...staticAssetMiss,
        headers: { ...staticAssetMiss.headers, ...(rollout && { [bridgeHeader]: rollout }) },
      })})
    }
    return previous.fetch(request, env, ctx)
  },
}
`
}

export function writeBridge(dist: string, rollout?: string) {
  const configPath = join(dist, "server/wrangler.json")
  const config = JSON.parse(readFileSync(configPath, "utf8"))
  const main = "static-bridge.js"
  // An archived bridge already wraps index.js. Replace the wrapper without nesting it.
  if (config.main !== "index.js" && config.main !== main)
    throw Error(`Unknown previous Worker entry: ${config.main}`)
  writeFileSync(join(dist, "server", main), wrapBridge(rollout))
  config.main = main
  writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n")
}

function staticManifest(dist: string, workerName: string) {
  const config = JSON.parse(readFileSync(join(dist, "server/wrangler.json"), "utf8"))
  if (config.name !== workerName || config.assets?.directory !== "../client")
    throw Error(`Expected the built testnet Worker in ${dist}`)

  const root = join(dist, staticPath)
  const manifest = new Map<string, string>()
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue
    const file = join(entry.parentPath, entry.name)
    const path = relative(root, file)
    if (!entry.isFile() || !buildAsset.test(path)) throw Error(`Unexpected build asset: ${file}`)
    manifest.set(path, createHash("sha256").update(readFileSync(file)).digest("hex"))
  }
  if (!manifest.size) throw Error(`No build assets in ${root}`)
  return new Map([...manifest].sort(([a], [b]) => a.localeCompare(b)))
}

export function stageDeploy(
  previousDist: string,
  nextBuild: string,
  output: string,
  workerName = "luster-testnet",
) {
  const nextDist = join(nextBuild, "dist")
  const maps = join(nextBuild, ".wrangler/client-errors")
  const { release } = JSON.parse(readFileSync(join(maps, "build.json"), "utf8"))
  if (typeof release !== "string" || !releaseId.test(release))
    throw Error("Expected the private map build for the next Worker")

  const destination = resolve(output)
  if (existsSync(destination)) throw Error(`Rollout already exists: ${destination}`)
  mkdirSync(dirname(destination), { recursive: true })
  const temporary = mkdtempSync(`${destination}.tmp-`)
  const bridge = join(temporary, "bridge/dist")
  const candidate = join(temporary, "next/dist")
  try {
    cpSync(previousDist, bridge, { recursive: true })
    cpSync(nextDist, candidate, { recursive: true })
    const previous = staticManifest(bridge, workerName)
    const next = staticManifest(candidate, workerName)
    for (const [path, hash] of next) {
      if (previous.has(path) && previous.get(path) !== hash)
        throw Error(`Different content at /_next/static/${path}`)
    }
    writeBridge(bridge)
    for (const [source, target, sourceFiles, targetFiles] of [
      [bridge, candidate, previous, next],
      [candidate, bridge, next, previous],
    ] as const) {
      for (const path of sourceFiles.keys()) {
        if (targetFiles.has(path)) continue
        const file = join(target, staticPath, path)
        mkdirSync(dirname(file), { recursive: true })
        copyFileSync(join(source, staticPath, path), file)
      }
    }
    const privateMaps = join(temporary, "next/.wrangler/client-errors")
    cpSync(join(maps, release), join(privateMaps, release), { recursive: true })
    copyFileSync(join(maps, "build.json"), join(privateMaps, "build.json"))
    const counts = {
      previous: previous.size,
      next: next.size,
      union: new Map([...previous, ...next]).size,
    }
    writeFileSync(
      join(temporary, "assets.json"),
      JSON.stringify(
        {
          counts,
          previous: Object.fromEntries(previous),
          next: Object.fromEntries(next),
        },
        null,
        2,
      ) + "\n",
    )
    renameSync(temporary, destination)
    return counts
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const [previousDist, destination, extra] = process.argv.slice(2)
  if (!previousDist || !destination || extra)
    throw Error("Usage: bun run deploy <previous-deployed-dist> <new-rollout-directory>")
  console.log(stageDeploy(previousDist, ".", destination))
  console.log(`Prepared ${destination}/bridge and ${destination}/next. See docs/DEPLOYMENT.md.`)
}
