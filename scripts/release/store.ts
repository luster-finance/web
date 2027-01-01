import { dlopen, FFIType } from "bun:ffi"
import { randomUUID } from "node:crypto"
import {
  closeSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { isAbsolute, join } from "node:path"

import { atomicJSON, readArchive, saveArchive, sha256, syncFile } from "./artifacts"
import type { Allocation } from "./cloud"
import type { PageFailure } from "./page-failures"
import { fullSHA, parseJSON, ReleaseError, requireCheck, versionID, type Stage } from "./process"

export type Hold = { id: string; reason: string; by: string; createdAt: string }
type HoldState = { revision: string; entries: Hold[] }
export type Observer = { name: string; colo: string; ssh?: string }
export type Step = {
  startedAt: string
  /** When a queued command got its turn. */
  ranAt?: string
  endedAt?: string
  ok?: boolean
  checks?: unknown
}
export type ReleaseRecord = {
  id: string
  sha: string
  previous: string
  versions: Partial<Record<Stage, string>>
  url: string
  observers: { name: string; colo: string }[]
  pages: string[]
  startedAt: string
  mergedAt: string | null
  /** Pull requests in this release, and those still unpublished after it. */
  published?: number[]
  unpublished?: number[]
  elapsedFromMergeSeconds?: number
  completedAt?: string
  result:
    | "preparing"
    | "switching"
    | "dry-run"
    | "undecided"
    | "released"
    | "not-started"
    | "restored"
    | "recovering"
  steps: Record<string, Step>
  /** What two page checks of the previous version showed before the switch. */
  baseline?: PageFailure[]
  accepted?: { by: string; reason: string; at: string }
  allocation?: Allocation
  /** Written before requesting traffic for next. */
  nextWriteStartedAt?: string | null
  /** The version confirmed when this release or restore completed. */
  servingVersion?: string
  manualRecovery?: {
    by: string
    reason: string
    at: string
    deploymentId: string
    originalSHA256: string
  }
  failure?: string
}

type Lock = "release" | "traffic" | "waiter"
type ManualSnapshot = { record: Buffer; holds: Buffer | undefined }
export type StoreLock = { descriptor: number; release(): void }
export interface ReleaseStore {
  lock(name: Lock): StoreLock | undefined
  pending(): ReleaseRecord | undefined
  latestTraffic(): ReleaseRecord | undefined
  save(record: ReleaseRecord): void
  manualSnapshot(id: string): ManualSnapshot
  assertManualRecovery(record: ReleaseRecord): void
  saveManualRecovery(record: ReleaseRecord, original: ManualSnapshot): void
  archives: {
    read(version: string): ReturnType<typeof readArchive>
    save(data: Parameters<typeof saveArchive>[1], source: string): void
  }
  runDirectory(id: string): string
  prune(live: string[], currentRun: string): string[]
  holds(): HoldState
  saveHolds(holds: Hold[]): void
  deferRelease(sha: string): void
  deferredRelease(): string | undefined
  clearDeferredRelease(): void
}

/** An undecided release also needs an answer before another one can start. */
const isUnfinished = ({ result }: ReleaseRecord) =>
  ["preparing", "switching", "undecided", "recovering"].includes(result)
const rolloutID = /^web-[a-f0-9]{12}-[a-f0-9-]{36}$/

export function localStore(path: string): ReleaseStore {
  requireCheck(
    isAbsolute(path),
    "LUSTER_RELEASE_STOREには保管フォルダーの絶対パスを指定してください。",
  )
  requireCheck(
    process.platform === "darwin" || process.platform === "linux",
    "公開にはmacOSまたはLinuxが必要です。",
  )
  mkdirSync(path, { recursive: true, mode: 0o700 })
  const root = realpathSync(path)
  const runs = join(root, "runs")
  const holds = join(root, "holds.json")
  const deferred = join(root, "waiting.json")
  mkdirSync(runs, { recursive: true, mode: 0o700 })
  mkdirSync(join(root, "versions"), { recursive: true, mode: 0o700 })
  syncFile(root)
  const {
    symbols: { flock },
  } = dlopen(process.platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6", {
    flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  })
  const runDirectory = (id: string) => {
    requireCheck(rolloutID.test(id), "公開記録のIDが不正です。")
    return join(runs, id)
  }
  const read = <T>(file: string) =>
    existsSync(file) ? parseJSON<T>("保管記録", readFileSync(file, "utf8")) : undefined
  const readOptional = (file: string) => (existsSync(file) ? readFileSync(file) : undefined)
  const backupPath = (dir: string) => join(dir, "release.before-manual-restore.json")
  const readBackup = (path: string) => {
    const metadata = lstatSync(path, { throwIfNoEntry: false })
    if (!metadata) return undefined
    requireCheck(
      metadata.isFile() && !(metadata.mode & 0o222),
      "手動切り戻しの控えは書き込み権限のない通常ファイルである必要があります。",
    )
    return readFileSync(path)
  }
  const manualSnapshot = (id: string) => {
    const record = readOptional(join(runDirectory(id), "release.json"))
    requireCheck(record, "指定したIDの公開記録がありません。")
    return { record, holds: readOptional(holds) }
  }
  const readRuns = () =>
    readdirSync(runs)
      .filter((id) => rolloutID.test(id))
      .flatMap((id) => {
        const record = read<ReleaseRecord>(join(runDirectory(id), "release.json"))
        if (!record) return []
        requireCheck(
          record.id === id &&
            fullSHA.test(record.sha) &&
            versionID.test(record.previous) &&
            (record.servingVersion === undefined || versionID.test(record.servingVersion)) &&
            Object.values(record.versions).every((value) => versionID.test(value)),
          "公開記録を読み取れません。",
        )
        return [record]
      })
  return {
    lock(name) {
      const descriptor = openSync(join(root, `${name}.lock`), "a", 0o600)
      // flock(LOCK_EX | LOCK_NB). Copies of this descriptor keep the lock until the last holder exits.
      if (flock(descriptor, 2 | 4) !== 0) {
        closeSync(descriptor)
        return undefined
      }
      return { descriptor, release: () => closeSync(descriptor) }
    },
    pending() {
      const unfinished = readRuns().filter(isUnfinished)
      requireCheck(unfinished.length <= 1, "未完了の公開記録が複数あります。")
      return unfinished[0]
    },
    latestTraffic() {
      // Keep ambiguous legacy completions so a newer journal cannot expose an older recovery.
      const traffic = readRuns()
        .filter(
          ({ result, steps }) =>
            result === "released" || result === "restored" || steps["switch-bridge"],
        )
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      const [latest, earlier] = traffic
      requireCheck(
        !latest ||
          (latest.startedAt !== earlier?.startedAt &&
            !traffic
              .slice(1)
              .some(({ previous }) => Object.values(latest.versions).includes(previous))),
        "最後に配分を変更した公開記録を特定できません。",
      )
      return latest
    },
    save(record) {
      const dir = runDirectory(record.id)
      if (mkdirSync(dir, { recursive: true, mode: 0o700 })) syncFile(runs)
      atomicJSON(join(dir, "release.json"), record)
    },
    manualSnapshot,
    assertManualRecovery(record) {
      const dir = runDirectory(record.id)
      const backup = readBackup(backupPath(dir))
      requireCheck(
        backup && sha256(backup) === record.manualRecovery?.originalSHA256,
        "手動切り戻しの元の記録を照合できません。",
      )
      syncFile(dir)
    },
    saveManualRecovery(record, original) {
      const dir = runDirectory(record.id)
      const current = manualSnapshot(record.id)
      requireCheck(
        current.record.equals(original.record) &&
          (original.holds ? current.holds?.equals(original.holds) : current.holds === undefined),
        "確認中に公開記録または停止の印が変わりました。",
      )
      const backup = backupPath(dir)
      const replacement = join(dir, ".manual-restore-replacement")
      const copy = join(dir, ".manual-restore-original")
      const cleanup = () => {
        for (const path of [replacement, copy]) if (existsSync(path)) unlinkSync(path)
      }
      let linked = false
      let replaced = false
      try {
        cleanup()
        writeFileSync(replacement, JSON.stringify(record, null, 2) + "\n", {
          mode: 0o600,
          flag: "wx",
        })
        syncFile(replacement)
        const saved = readBackup(backup)
        if (saved) requireCheck(saved.equals(original.record), "元の公開記録の控えが一致しません。")
        else {
          writeFileSync(copy, original.record, { mode: 0o400, flag: "wx" })
          syncFile(copy)
          linkSync(copy, backup)
          linked = true
          unlinkSync(copy)
        }
        syncFile(dir)
        renameSync(replacement, join(dir, "release.json"))
        replaced = true
        syncFile(dir)
      } catch (error) {
        if (linked && !replaced) {
          unlinkSync(backup)
          syncFile(dir)
        }
        if (error instanceof ReleaseError) throw error
        throw new ReleaseError(
          replaced
            ? "手動切り戻しの記録をディスクに確定できたか確認できません。再実行して照合してください。"
            : "手動切り戻しの記録を保存できませんでした。",
        )
      } finally {
        cleanup()
      }
    },
    runDirectory,
    prune(live, currentRun) {
      const records = readRuns()
      const recent = records
        .filter(({ result }) => result === "released")
        .sort((a, b) => b.completedAt!.localeCompare(a.completedAt!))
        .slice(0, 10)
      const byVersion = (record: ReleaseRecord) => Object.values(record.versions)
      const kept = new Set(live)
      for (const record of records) {
        const versions = byVersion(record)
        if (
          isUnfinished(record) ||
          recent.includes(record) ||
          versions.some((id) => live.includes(id))
        ) {
          for (const id of [record.previous, ...versions]) kept.add(id)
        }
      }
      const archived = join(root, "versions")
      for (const id of readdirSync(archived)) {
        if (versionID.test(id) && !kept.has(id)) rmSync(join(archived, id), { recursive: true })
      }
      return records.flatMap((record) =>
        record.id === currentRun || isUnfinished(record) ? [] : [runDirectory(record.id)],
      )
    },
    archives: {
      read: (version) => readArchive(root, version),
      save: (data, source) => saveArchive(root, data, source),
    },
    holds: () => read<HoldState>(holds) ?? { revision: "", entries: [] },
    saveHolds: (entries) => atomicJSON(holds, { revision: randomUUID(), entries }),
    deferRelease: (sha) => atomicJSON(deferred, { sha }),
    deferredRelease: () => read<{ sha: string }>(deferred)?.sha,
    clearDeferredRelease() {
      if (existsSync(deferred)) unlinkSync(deferred)
    },
  }
}
