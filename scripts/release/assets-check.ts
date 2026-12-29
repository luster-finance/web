import { readFileSync } from "node:fs"
import { extname } from "node:path"

import { hashes, sha256, staticHashes, type Hashes, type StaticManifest } from "./artifacts"
import {
  answeringVersion,
  bridgeProbePath,
  fetchAssets,
  type BridgeIdentity,
  type ProbeReply,
  type ProbeRequest,
  type StaticFailure,
} from "./observer"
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
const bridgeMinimum = 120_000
const bridgeWindow = 60_000
const bridgeDeadline = 300_000
const roundPause = 5_000
const roundTimeout = 20_000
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

function matches(point: Point, { hash, mime, noStore, html }: Probe, reply?: ProbeReply) {
  if (!reply || (point.colo && point.colo !== reply.colo)) return false
  if (hash) return reply.status === 200 && reply.sha256 === hash && (!mime || mime.test(reply.mime))
  if (html)
    return (
      reply.status === 200 &&
      reply.mime.startsWith("text/html") &&
      !!reply.statics?.length &&
      reply.statics.every((file) => file in html)
    )
  return reply.status === 404 && (!noStore || (reply.bytes === 0 && reply.noStore))
}

function failedProbe(
  point: Point,
  path: string,
  reply?: ProbeReply,
  bridge?: BridgeIdentity,
): StaticFailure {
  return {
    path: new URL(path, point.origin).pathname,
    observer: point.name,
    status: reply?.status ?? null,
    colo: reply?.colo || undefined,
    version: answeringVersion(reply, bridge),
    at: reply?.at ?? new Date().toISOString(),
  }
}

/** Rereads only the mismatched files for up to `wait` milliseconds after the first read. */
async function checkAt(
  point: Point,
  probes: Probe[],
  wait = 0,
  until = Infinity,
  bridge?: BridgeIdentity,
) {
  const start = performance.now()
  let deadline = until
  let misses = probes
  const colos = new Set<string>()
  const failures: StaticFailure[] = []
  let firstFailures = 0
  for (let attempt = 0; misses.length; attempt++) {
    const remaining = deadline - performance.now()
    if (remaining <= 0) break
    const replies = await fetchAt(
      point,
      misses.map(({ path }) => path),
      Number.isFinite(remaining) ? Math.ceil(remaining) : undefined,
    ).catch(() => [])
    const byPath = new Map(replies.map((reply) => [reply.path, reply]))
    misses = misses.filter((probe) => {
      const reply = byPath.get(probe.path)
      if (reply?.colo) colos.add(reply.colo)
      if (matches(point, probe, reply)) return false
      if (!probe.html) failures.push(failedProbe(point, probe.path, reply, bridge))
      return true
    })
    if (attempt === 0) {
      firstFailures = misses.length
      deadline = Math.min(until, performance.now() + wait)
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
    failures,
    elapsedSeconds: Math.round((performance.now() - start) / 100) / 10,
    passed: misses.length === 0,
  }
}

type Promotion = BridgeIdentity & { confirmedAt: number }

const bridgeAge = (confirmedAt: number) => Math.max(0, Date.now() - confirmedAt)

export async function checkPromotion(
  base: string,
  observers: Observer[],
  { previous, next }: StaticManifest,
  { rollout, version, confirmedAt }: Promotion,
) {
  requireCheck(Object.keys(next).length, "nextの静的ファイル照合表が空です。")
  const probes = probeTable(
    Object.fromEntries(
      Object.entries(next).flatMap(([path, hash]) =>
        previous[path] === hash ? [] : [[`_next/static/${path}`, hash]],
      ),
    ),
  )
  probes.push({ path: bridgeProbePath, hash: sha256(rollout) })
  const confirmed = performance.now() - bridgeAge(confirmedAt)
  const deadline = confirmed + bridgeDeadline
  const observations = observers.map((observer) => ({
    point: { ...observer, origin: base },
    colos: new Set<string>(),
    reads: 0,
    replies: 0,
    firstObservedAt: undefined as string | undefined,
    lastObservedAt: undefined as string | undefined,
    failures: [] as StaticFailure[],
  }))
  let goodSince: { elapsed: number; at: string } | undefined
  let lastRound: number | undefined
  let passed = false
  for (let started = performance.now(); started < deadline; started = performance.now()) {
    if (lastRound !== undefined && started - lastRound > roundPause + roundTimeout)
      goodSince = undefined
    const timeout = Math.min(roundTimeout, Math.ceil(deadline - started))
    const matchesRound = await Promise.all(
      observations.map(async (row) => {
        row.reads += probes.length
        const replies = await fetchAt(
          row.point,
          probes.map(({ path }) => path),
          timeout,
        ).catch(() => [])
        const observedAt = new Date().toISOString()
        row.firstObservedAt ??= observedAt
        row.lastObservedAt = observedAt
        row.replies += replies.length
        const byPath = new Map(replies.map((reply) => [reply.path, reply]))
        let correct = true
        for (const probe of probes) {
          const reply = byPath.get(probe.path)
          if (reply?.colo) row.colos.add(reply.colo)
          const identified = reply?.version !== "unknown" ? reply?.version : undefined
          const marker = reply?.bridge
          if (
            matches(row.point, probe, reply) &&
            (!identified || identified === version) &&
            (!marker || marker === rollout) &&
            (probe.path !== bridgeProbePath || (marker === rollout && reply?.noStore))
          )
            continue
          row.failures.push(failedProbe(row.point, probe.path, reply, { rollout, version }))
          correct = false
        }
        return correct
      }),
    )
    const ended = performance.now()
    lastRound = ended
    if (ended - started > roundTimeout || !matchesRound.every(Boolean)) goodSince = undefined
    else goodSince ??= { elapsed: ended, at: new Date(Date.now()).toISOString() }
    if (
      ended <= deadline &&
      ended - confirmed >= bridgeMinimum &&
      goodSince !== undefined &&
      started - goodSince.elapsed >= bridgeWindow &&
      observations.length > 0
    ) {
      passed = true
      break
    }
    const pause = Math.min(roundPause, deadline - ended)
    if (pause > 0) await Bun.sleep(pause)
  }
  return {
    passed,
    expiresAt: passed
      ? Date.now() + Math.min(roundTimeout, deadline - performance.now())
      : undefined,
    minimumSeconds: bridgeMinimum / 1000,
    continuousSeconds: bridgeWindow / 1000,
    deadlineSeconds: bridgeDeadline / 1000,
    roundPauseSeconds: roundPause / 1000,
    roundTimeoutSeconds: roundTimeout / 1000,
    candidateOnlyFiles: probes.length - 1,
    matchingSince: goodSince?.at,
    rows: observations.map(({ point, colos, ...row }) => ({
      name: point.name,
      expectedColo: point.colo,
      colos: [...colos],
      ...row,
    })),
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
  /** Files still needed by open pages from the version we restored away from. */
  retained?: Hashes
  manifest: StaticManifest
  previousActive: Hashes
  pages: string[]
  /** The build files that the pages of this version load. */
  pageStatic: Hashes
  probeID: string
  promotion?: Promotion
  bridge?: BridgeIdentity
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
  for (const [path, hash] of Object.entries(check.retained ?? {})) {
    const file = `_next/static/${path}`
    requireCheck(files[file] === hash, "切り戻し先に開いているページの静的ファイルがありません。")
    changed[file] = hash
  }
  const removed = Object.keys(before ?? {})
    .filter((path) => !(path in files))
    .map((path) => ({ path: `/${path}`, noStore: `/${path}`.startsWith(prefix) }))
  const pages = check.pages.map((path) => ({ path, html: check.pageStatic }))
  const samples = samplesFor(manifest, check.previousActive)
  const missing = absentProbes(samples, { ...manifest.previous, ...manifest.next }, check.probeID)
  const until = check.promotion
    ? performance.now() + bridgeDeadline - bridgeAge(check.promotion.confirmedAt)
    : undefined
  const rows = await Promise.all(
    points.map(async (point) => {
      const propagation = await checkAt(
        point,
        [...samples, ...missing],
        propagationLimit,
        until,
        check.bridge,
      )
      const difference = propagation.passed
        ? await checkAt(
            point,
            [...probeTable(changed), ...removed, ...pages],
            propagationLimit,
            until,
            check.bridge,
          )
        : undefined
      return { propagation, difference, passed: propagation.passed && difference?.passed === true }
    }),
  )
  const edgePassed = rows.every(({ passed }) => passed)
  const promotion =
    edgePassed && check.promotion
      ? await checkPromotion(base, observers, manifest, check.promotion)
      : undefined
  return {
    rows,
    promotion,
    summary:
      check.promotion && (!edgePassed || !promotion?.passed)
        ? "期限内に全観測地点でbridgeの確認がそろいませんでした。"
        : undefined,
    served: Object.keys(files).length,
    compared: before !== undefined,
    passed: edgePassed && (promotion?.passed ?? true),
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
