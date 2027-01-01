import {
  closeSync,
  constants,
  cpSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { dirname, join, relative } from "node:path"
import { isDeepStrictEqual } from "node:util"

import { fullSHA, parseJSON, requireCheck, stages, versionID, type Stage, worker } from "./process"
import type { ReleaseRecord } from "./store"

export type Hashes = Record<string, string>
export type StaticManifest = { previous: Hashes; next: Hashes }
export type WorkerConfig = {
  name: string
  main: string
  no_bundle?: boolean
  workers_dev?: boolean
  preview_urls?: boolean
  compatibility_date: string
  compatibility_flags?: string[]
  vars?: Record<string, unknown>
  migrations?: { tag: string }[]
  d1_databases?: { binding: string; migrations_dir?: string }[]
  r2_buckets?: { binding: string; bucket_name: string }[]
} & Record<string, unknown>

export const sha256 = (data: string | Buffer) => Bun.SHA256.hash(data, "hex")
export const configPath = (dist: string) => join(dist, "server/wrangler.json")
export const stageDist = (rollout: string, stage: string) => join(rollout, stage, "dist")

export function config(path: string): WorkerConfig {
  const value = Bun.JSONC.parse(readFileSync(path, "utf8")) as WorkerConfig
  requireCheck(
    value.name === worker && value.workers_dev === false && value.preview_urls === false,
    "Workerの公開設定が想定と違います。",
  )
  return value
}

export function hashes(root: string): Hashes {
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => {
      requireCheck(entry.isFile(), "成果物に通常のファイル以外が含まれています。")
      return relative(root, join(entry.parentPath, entry.name))
    })
    .sort()
  return Object.fromEntries(files.map((path) => [path, sha256(readFileSync(join(root, path)))]))
}

export const copyDist = (source: string, target: string) =>
  cpSync(source, target, { recursive: true, mode: constants.COPYFILE_FICLONE })

export function localRollout(
  source: string,
  target: string,
  snapshots: Record<(typeof stages)[number], Hashes>,
) {
  for (const stage of stages) {
    const copy = stageDist(target, stage)
    copyDist(stageDist(source, stage), copy)
    requireCheck(
      isDeepStrictEqual(hashes(copy), snapshots[stage]),
      "ローカル確認用に複製したdistのSHA-256が一致しません。",
    )
  }
  cpSync(join(source, "assets.json"), join(target, "assets.json"))
}

export const staticHashes = (dist: string) => hashes(join(dist, "client/_next/static"))

export function syncFile(path: string) {
  const fd = openSync(path, "r")
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

export function atomicJSON(path: string, data: unknown) {
  const temp = `${path}.tmp`
  writeFileSync(temp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 })
  syncFile(temp)
  renameSync(temp, path)
  syncFile(dirname(path))
}

type Archive = {
  version: string
  commit: string
  files: Hashes
  activeStatic: Hashes
  stage?: Stage
}
export type ArchivedDist = Archive & { dist: string }

export function recoveryArchives(
  record: Pick<ReleaseRecord, "previous" | "versions" | "steps" | "nextWriteStartedAt">,
  read: (id: string) => ArchivedDist,
) {
  // Older journals did not distinguish entering switch-next from sending its write.
  const nextMayBeServed =
    record.nextWriteStartedAt === undefined
      ? !!record.steps["switch-next"]
      : record.nextWriteStartedAt !== null
  const target = nextMayBeServed ? record.versions.bridge : record.previous
  const replaced = nextMayBeServed ? record.versions.next : record.versions.bridge
  requireCheck(target && (!nextMayBeServed || replaced), "切り戻し先と照合する版を特定できません。")
  const archive = read(target)
  const before =
    replaced && (nextMayBeServed || record.steps["switch-bridge"]) ? read(replaced) : undefined
  if (nextMayBeServed) {
    const files = staticHashes(archive.dist)
    requireCheck(
      archive.stage === "bridge" &&
        before?.stage === "next" &&
        Object.entries(staticHashes(before.dist)).every(([path, hash]) => files[path] === hash),
      "切り戻し先のbridgeにnextの静的ファイルがそろっていません。",
    )
  }
  return { archive, before }
}

export function verifyArchivedBridge(
  previous: ArchivedDist,
  bridge: ArchivedDist,
  next: ArchivedDist,
) {
  const retainedFiles = (archive: ArchivedDist) =>
    Object.fromEntries(
      Object.entries(archive.files).filter(
        ([path]) =>
          !path.startsWith("client/_next/static/") &&
          path !== "server/wrangler.json" &&
          path !== "server/static-bridge.js",
      ),
    )
  const previousSettings = config(configPath(previous.dist))
  const bridgeSettings = config(configPath(bridge.dist))
  const nextSettings = config(configPath(next.dist))
  requireCheck(
    previous.stage !== "stop" &&
      ["index.js", "static-bridge.js"].includes(previousSettings.main) &&
      bridge.commit === previous.commit &&
      isDeepStrictEqual(retainedFiles(bridge), retainedFiles(previous)) &&
      isDeepStrictEqual(bridge.activeStatic, previous.activeStatic),
    "bridgeのコード・commit・現行の静的ファイルが保管した前の版と一致しません。",
  )
  const retained = staticHashes(bridge.dist)
  const prior = staticHashes(previous.dist)
  const upcoming = staticHashes(next.dist)
  requireCheck(
    isDeepStrictEqual(retained, upcoming) &&
      Object.entries(prior).every(([path, hash]) => retained[path] === hash),
    "切り戻し先のbridgeに両版の静的ファイルがそろっていません。",
  )
  requireCheck(
    isDeepStrictEqual(bridgeSettings, {
      ...previousSettings,
      main: "static-bridge.js",
      vars: { ...previousSettings.vars, ...measurementValues(nextSettings, "next") },
    }),
    "bridgeの設定が保管した前の版と一致しません。",
  )
}

const archivePath = (store: string, id: string) => join(store, "versions", id)

function checkArchive(data: Archive, dist: string) {
  const files = hashes(dist)
  requireCheck(
    files["server/index.js"] &&
      files["server/wrangler.json"] &&
      isDeepStrictEqual(files, data.files),
    "保管したdistのSHA-256が一致しません。",
  )
  const statics = staticHashes(dist)
  const entries = Object.entries(data.activeStatic)
  requireCheck(
    entries.length && entries.every(([path, hash]) => statics[path] === hash),
    "保管した静的ファイルの照合表が一致しません。",
  )
  config(configPath(dist))
}

export function readArchive(store: string, version: string): ArchivedDist {
  requireCheck(versionID.test(version), "配信中の版IDが不正です。")
  const path = archivePath(store, version)
  requireCheck(existsSync(join(path, "archive.json")), "配信中の版のdistが保管されていません。")
  const data = parseJSON<Archive>("保管記録", readFileSync(join(path, "archive.json"), "utf8"))
  requireCheck(
    data.version === version &&
      fullSHA.test(data.commit) &&
      (data.stage === undefined || stages.includes(data.stage)),
    "保管記録の版ID・commit・段が不正です。",
  )
  const dist = join(path, "dist")
  checkArchive(data, dist)
  return { ...data, dist }
}

export function saveArchive(store: string, data: Archive, source: string) {
  const dest = archivePath(store, data.version)
  if (existsSync(dest)) {
    const { dist: _dist, stage: existingStage, ...existing } = readArchive(store, data.version)
    const { stage, ...incoming } = data
    requireCheck(
      isDeepStrictEqual(incoming, existing) &&
        (existingStage === undefined || stage === existingStage),
      "同じ版IDに別の成果物が保管されています。",
    )
    if (!existingStage && stage) atomicJSON(join(dest, "archive.json"), data)
    return
  }
  const parent = dirname(dest)
  mkdirSync(parent, { recursive: true })
  const temp = mkdtempSync(join(parent, ".pending-"))
  try {
    const dist = join(temp, "dist")
    copyDist(source, dist)
    checkArchive(data, dist)
    for (const path of Object.keys(data.files)) syncFile(join(dist, path))
    // Flush nested entries before publishing the archive's name.
    for (const path of readdirSync(dist, { recursive: true, withFileTypes: true }).reverse()) {
      if (path.isDirectory()) syncFile(join(path.parentPath, path.name))
    }
    syncFile(dist)
    atomicJSON(join(temp, "archive.json"), data)
    renameSync(temp, dest)
    syncFile(parent)
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

export function importedArchive(
  version: string,
  commit: string,
  dist: string,
  table: string,
  stage?: Stage,
): Archive {
  const files = hashes(dist)
  const names = Object.keys(files)
  requireCheck(names.length, "取り込むdistが空です。")
  const checks = new Map<string, string>()
  for (const line of readFileSync(table, "utf8").trimEnd().split("\n")) {
    const match = /^([a-f0-9]{64}) [ *](.+)$/.exec(line)
    requireCheck(match && !checks.has(match[2]), "取り込み用のSHA-256照合表が不正です。")
    checks.set(match[2], match[1])
  }
  // Accept the old rollout-wide table as well as a table relative to dist.
  const suffix = names[0]
  const prefixes = [...checks.keys()]
    .filter((key) => key.endsWith(suffix))
    .map((key) => key.slice(0, -suffix.length))
  const matches = prefixes.filter(
    (prefix) =>
      [...checks.keys()].filter((key) => key.startsWith(prefix)).length === names.length &&
      names.every((name) => checks.get(prefix + name) === files[name]),
  )
  requireCheck(matches.length === 1, "取り込むdistがSHA-256照合表と一致しません。")
  let activeStatic = staticHashes(dist)
  const manifests = [...checks.keys()].filter((key) => /(?:^|\/)assets\.json$/.test(key))
  if (manifests.length === 1) {
    const path = join(dirname(table), manifests[0])
    const contents = readFileSync(path)
    requireCheck(
      sha256(contents) === checks.get(manifests[0]),
      "取り込み用のassets.jsonが一致しません。",
    )
    const manifest = parseJSON<StaticManifest>("assets.json", contents.toString())
    activeStatic = matches[0].endsWith("bridge/dist/") ? manifest.previous : manifest.next
  }
  const settings = config(configPath(dist))
  const inferred =
    settings.main === "static-bridge.js"
      ? "bridge"
      : Object.hasOwn(settings.vars ?? {}, "QUOTE_BUYERS")
        ? "next"
        : "stop"
  return { version, commit, files, activeStatic, stage: stage ?? inferred }
}

export function verifyStaging(rollout: string, previous: ArchivedDist): StaticManifest {
  const manifest = parseJSON<StaticManifest>(
    "assets.json",
    readFileSync(join(rollout, "assets.json"), "utf8"),
  )
  requireCheck(
    isDeepStrictEqual(manifest.previous, staticHashes(previous.dist)) &&
      Object.keys(manifest.next).length,
    "旧版の静的ファイルと照合表が一致しません。",
  )
  for (const [path, hash] of Object.entries(manifest.next)) {
    requireCheck(
      !(path in manifest.previous) || manifest.previous[path] === hash,
      "同じ静的URLに異なる内容が含まれています。",
    )
  }
  const union = { ...manifest.previous, ...manifest.next }
  const bridge = stageDist(rollout, "bridge")
  requireCheck(
    isDeepStrictEqual(staticHashes(bridge), union) &&
      isDeepStrictEqual(staticHashes(stageDist(rollout, "next")), union) &&
      config(configPath(bridge)).main === "static-bridge.js" &&
      sha256(readFileSync(join(bridge, "server/index.js"))) === previous.files["server/index.js"],
    "bridgeとnextの静的ファイルまたは旧Workerが一致しません。",
  )
  return manifest
}

export function prepareStop(rollout: string) {
  const next = stageDist(rollout, "next")
  const stop = stageDist(rollout, "stop")
  const settings = config(configPath(next))
  requireCheck(
    settings.no_bundle && settings.vars && Object.hasOwn(settings.vars, "QUOTE_BUYERS"),
    "stopの元になるnextの設定が想定と違います。",
  )
  copyDist(next, stop)
  requireCheck(isDeepStrictEqual(hashes(next), hashes(stop)), "stopの複製がnextと一致しません。")
  delete settings.vars.QUOTE_BUYERS
  writeFileSync(configPath(stop), JSON.stringify(settings, null, 2) + "\n")
}

/** Public vars that turn on analytics in production. */
export const measurementNames = ["GA4_MEASUREMENT_ID", "GA4_FRAME_ORIGIN"] as const

export function measurementValues(settings: WorkerConfig, label: string) {
  const values = Object.fromEntries(measurementNames.map((name) => [name, settings.vars?.[name]]))
  const missing = measurementNames.filter((name) => {
    const value = values[name]
    return typeof value !== "string" || !value.trim()
  })
  requireCheck(!missing.length, `計測の設定がありません。${label} ${missing.join(" ")}`)
  return values
}

/** The bridge keeps the previous code and settings, which can predate the analytics vars. */
export function addMeasurement(rollout: string) {
  const path = configPath(stageDist(rollout, "bridge"))
  const settings = config(path)
  const values = measurementValues(config(configPath(stageDist(rollout, "next"))), "next")
  writeFileSync(
    path,
    JSON.stringify({ ...settings, vars: { ...settings.vars, ...values } }, null, 2) + "\n",
  )
}

/** Each uploaded version must measure with the values in the release commit's settings. */
export function verifyMeasurement(rollout: string, source: WorkerConfig) {
  const expected = measurementValues(source, "wrangler.jsonc")
  for (const stage of stages) {
    const values = measurementValues(config(configPath(stageDist(rollout, stage))), stage)
    requireCheck(
      isDeepStrictEqual(values, expected),
      `${stage}の計測の設定がwrangler.jsoncと違います。`,
    )
  }
}
