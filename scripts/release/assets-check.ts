import { readFileSync } from "node:fs"
import { extname } from "node:path"

import { hashes, staticHashes, type Hashes, type StaticManifest } from "./artifacts"
import { fetchAssets, type ProbeReply, type ProbeRequest } from "./observer"
import { command, parseJSON, requireCheck } from "./process"
import type { Observer } from "./store"

type Probe = {
  path: string
  hash?: string
  mime?: RegExp
  /** An absent build file: empty, and never cached. */
  noStore?: boolean
  /** A page, with the files of the build that must serve it. */
  html?: Hashes
}
type Point = { name: string; colo?: string; ssh?: string; origin: string }
const prefix = "/_next/static/"
const propagationLimit = 120_000
/** The pages that the browser checks open. */
export const mainPages = ["/", "/market", "/coins/10", "/profile", "/trade-demo"]
const mime: Record<string, RegExp> = {
  ".css": /^text\/css\b/i,
  ".js": /javascript|ecmascript/i,
  ".m4a": /^audio\//i,
}
const canServe = (path: string) =>
  !["_headers", "_redirects", ".assetsignore", "wrangler.json", ".dev.vars"].includes(path) &&
  !path.startsWith(".vite/") &&
  !path.endsWith(".map")
const singleQuote = (text: string) => "'" + text.replaceAll("'", "'\\''") + "'"

function probeTable(files: Hashes): Probe[] {
  return Object.entries(files).map(([path, hash]) => ({
    path: `/${path}`,
    hash,
    mime: path.startsWith("_next/static/") ? mime[extname(path)] : undefined,
  }))
}

function absentProbes(samples: Probe[], existing: Hashes, stem: string) {
  const paths = new Set([`${prefix}chunks/${stem}.js`, `${prefix}chunks/${stem}.js.map`])
  for (const { path } of samples) {
    if (path.endsWith(".js")) paths.add(path + ".map")
  }
  return [...paths].map((path) => {
    requireCheck(
      !(path.slice(prefix.length) in existing),
      "未配信の検証用ファイルが成果物に含まれています。",
    )
    return { path, noStore: true }
  })
}

function samplesFor(manifest: StaticManifest, active: Hashes) {
  const { previous, next } = manifest
  const shared = Object.keys(previous).filter((path) => path in next)
  const samples: Probe[] = []
  for (const [side, paths, files] of [
    ["previous", Object.keys(previous).filter((path) => !(path in next)), previous],
    ["next", Object.keys(next).filter((path) => !(path in previous)), next],
    ["shared", shared, previous],
  ] as const) {
    const ordered = paths.sort(
      (a, b) =>
        (side === "previous" ? Number(!(a in active)) - Number(!(b in active)) : 0) ||
        Number(!a.startsWith("chunks/")) - Number(!b.startsWith("chunks/")) ||
        a.localeCompare(b),
    )
    const chosen = new Set(
      [".js", ".css"].map((kind) => ordered.find((path) => path.endsWith(kind))),
    )
    if (side === "next") chosen.add(ordered[0])
    if (side !== "shared") chosen.add(ordered.find((path) => path.endsWith("/_buildManifest.js")))
    for (const path of chosen) {
      if (path) samples.push({ path: prefix + path, hash: files[path], mime: mime[extname(path)] })
    }
  }
  return samples
}

async function fetchAt(point: Point, paths: string[], timeout?: number) {
  const job: ProbeRequest = {
    origin: point.origin,
    paths,
    concurrency: point.colo ? 4 : 12,
    timeout,
  }
  if (!point.ssh) return fetchAssets(job)
  const source = readFileSync(new URL("observer.ts", import.meta.url), "utf8")
  const transpiler = new Bun.Transpiler({ loader: "ts", target: "node" })
  // The source uses ESM so the remote needs only standard Node, not this repository or Bun.
  const remote =
    transpiler.transformSync(source) +
    `
    import { readFileSync } from "node:fs";
    console.log(JSON.stringify(await fetchAssets(JSON.parse(readFileSync(0, "utf8")))));
  `
  return parseJSON<ProbeReply[]>(
    `観測地点 ${point.name}`,
    await command(
      `観測地点 ${point.name}`,
      [
        "ssh",
        "-o",
        "BatchMode=yes",
        "-o",
        "ConnectTimeout=8",
        point.ssh,
        `node --input-type=module -e ${singleQuote(remote)}`,
      ],
      { input: JSON.stringify(job), timeout: timeout ?? 240_000 },
    ),
  )
}

/** Rereads only the mismatched files for up to `wait` milliseconds after the first read. */
async function checkAt(point: Point, probes: Probe[], wait = 0) {
  const start = performance.now()
  let deadline = Infinity
  let misses = probes
  const colos = new Set<string>()
  let firstFailures = 0
  for (let attempt = 0; misses.length; attempt++) {
    const remaining = deadline - performance.now()
    if (remaining <= 0) break
    const replies = await fetchAt(
      point,
      misses.map(({ path }) => path),
      attempt === 0 ? undefined : Math.ceil(remaining),
    ).catch(() => [])
    const byPath = new Map(replies.map((reply) => [reply.path, reply]))
    misses = misses.filter(({ path, hash, mime, noStore, html }) => {
      const reply = byPath.get(path)
      if (!reply) return true
      if (reply.colo) colos.add(reply.colo)
      if (point.colo && point.colo !== reply.colo) return true
      if (hash)
        return reply.status !== 200 || reply.sha256 !== hash || (mime && !mime.test(reply.mime))
      if (html)
        return (
          reply.status !== 200 ||
          !reply.mime.startsWith("text/html") ||
          !reply.statics?.length ||
          reply.statics.some((file) => !(file in html))
        )
      return reply.status !== 404 || (noStore && (reply.bytes !== 0 || !reply.noStore))
    })
    if (attempt === 0) {
      firstFailures = misses.length
      deadline = performance.now() + wait
    }
    if (misses.length) {
      const pause = Math.min(3_000, deadline - performance.now())
      if (pause > 0) await Bun.sleep(pause)
    }
  }
  return {
    name: point.name,
    colos: [...colos],
    expected: probes.length,
    correct: probes.length - misses.length,
    firstFailures,
    failedPaths: misses.map(({ path }) => path),
    elapsedSeconds: Math.round((performance.now() - start) / 100) / 10,
    passed: misses.length === 0,
  }
}

export async function checkObservers(base: string, observers: Observer[], dist: string) {
  const [path, hash] =
    Object.entries(staticHashes(dist)).find(([path]) => path.endsWith(".js")) ?? []
  requireCheck(path && hash, "観測地点の確認に使う静的ファイルがありません。")
  const rows = await Promise.all(
    observers.map((point) =>
      checkAt(
        { ...point, origin: base },
        [{ path: prefix + path, hash, mime: mime[".js"] }],
        10_000,
      ),
    ),
  )
  return { rows, passed: rows.every(({ passed }) => passed) }
}

export async function checkLocalAssets(base: string, manifest: StaticManifest, probeID: string) {
  const union = { ...manifest.previous, ...manifest.next }
  const probes = probeTable(
    Object.fromEntries(Object.entries(union).map(([path, hash]) => ["_next/static/" + path, hash])),
  )
  const missing = absentProbes(
    probes.filter(({ path }) => path.endsWith("_buildManifest.js")),
    union,
    probeID,
  )
  return checkAt({ name: "local", origin: base }, [...probes, ...missing])
}

/** Files that visitors can load from a dist, keyed by their path under client/. */
const served = (files: Hashes): Hashes =>
  Object.fromEntries(
    Object.entries(files).flatMap(([path, hash]) => {
      const file = path.slice("client/".length)
      return path.startsWith("client/") && canServe(file) ? [[file, hash]] : []
    }),
  )

type EdgeCheck = {
  dist: string
  /** Every file of the version that was live before. Without it, every served file is read. */
  before?: Hashes
  manifest: StaticManifest
  previousActive: Hashes
  pages: string[]
  /** The build files that the pages of this version load. */
  pageStatic: Hashes
  probeID: string
}

export async function checkEdge(base: string, observers: Observer[], check: EdgeCheck) {
  const { manifest } = check
  const points = observers.map((point) => ({ ...point, origin: base }))
  const files = served(hashes(check.dist))
  requireCheck(Object.keys(files).length, "配信されたファイルの照合表が空です。")
  const before = check.before && served(check.before)
  const changed = Object.fromEntries(
    Object.entries(files).filter(([path, hash]) => before?.[path] !== hash),
  )
  const removed = Object.keys(before ?? {})
    .filter((path) => !(path in files))
    .map((path) => ({ path: `/${path}`, noStore: `/${path}`.startsWith(prefix) }))
  const pages = check.pages.map((path) => ({ path, html: check.pageStatic }))
  const samples = samplesFor(manifest, check.previousActive)
  const missing = absentProbes(samples, { ...manifest.previous, ...manifest.next }, check.probeID)
  const rows = await Promise.all(
    points.map(async (point) => {
      const propagation = await checkAt(point, [...samples, ...missing], propagationLimit)
      const difference = propagation.passed
        ? await checkAt(point, [...probeTable(changed), ...removed, ...pages], propagationLimit)
        : undefined
      return { propagation, difference, passed: propagation.passed && difference?.passed === true }
    }),
  )
  return {
    rows,
    served: Object.keys(files).length,
    compared: before !== undefined,
    passed: rows.every(({ passed }) => passed),
  }
}

export async function checkInventory(base: string, table: string) {
  const inventoryMime = {
    ".json": /^application\/json\b/i,
    ".webp": /^image\/webp\b/i,
  }
  const found = new Set<string>()
  const counts = { original: 0, v3: 0 }
  const probes = readFileSync(table, "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => {
      const entry = /^([a-f0-9]{64}) [ *]([a-zA-Z0-9_/.-]+)$/.exec(line)
      requireCheck(entry, "在庫の照合表の書式が不正です。")
      const file = entry[2]
      const kind = extname(file)
      requireCheck(kind === ".json" || kind === ".webp", "在庫のファイル形式が不正です。")
      requireCheck(!found.has(file), "在庫の照合表にファイルが重複しています。")
      found.add(file)
      counts[file.startsWith("v3/") ? "v3" : "original"]++
      return { hash: entry[1], path: "/inventory/" + file, mime: inventoryMime[kind] }
    })
  requireCheck(
    counts.original === 112 && counts.v3 === 112,
    "在庫の照合表には元の在庫とV3が各112件必要です。",
  )
  return checkAt({ name: "inventory", origin: base }, probes)
}
