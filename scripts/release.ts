import { randomUUID } from "node:crypto"
import { existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { isDeepStrictEqual } from "node:util"
import { parseArgs } from "node:util"

import {
  addMeasurement,
  config,
  configPath,
  hashes,
  importedArchive,
  localRollout,
  measurementValues,
  prepareStop,
  recoveryArchives,
  sha256,
  stageDist,
  verifyArchivedBridge,
  verifyMeasurement,
  verifyStaging,
  type ArchivedDist,
  type StaticManifest,
} from "./release/artifacts"
import type { checkEdge } from "./release/assets-check"
import {
  bridgeDeadline,
  monotonicMs,
  requireTrafficDeadline,
  TrafficWriteNotStarted,
} from "./release/clock"
import {
  allocationText,
  Cloud,
  guardChanges,
  onlyVersion,
  verifyUploaded,
  type Allocation,
  type Version,
} from "./release/cloud"
import {
  failuresText,
  failureText,
  judgeFailures,
  publicPageFailuresText,
  type PageFailure,
} from "./release/page-failures"
import {
  command,
  fullSHA,
  heavyCommand,
  origin,
  parseJSON,
  targetBranch,
  ReleaseError,
  requireCheck,
  stages,
  versionID,
  worker,
} from "./release/process"
import {
  localStore,
  type Hold,
  type Observer,
  type ReleaseRecord,
  type ReleaseStore,
  type Step,
  type StoreLock,
} from "./release/store"
import { confirmTarget, selectTarget, type Selection, type Target } from "./release/target"
import { wrapBridge, writeBridge } from "./stage-deploy"

const settingsPath = fileURLToPath(new URL("../wrangler.jsonc", import.meta.url))
const checksPath = fileURLToPath(new URL("./release/checks.ts", import.meta.url))
const now = () => new Date().toISOString()
const exits = {
  success: 0,
  stopped: 9,
  restored: 10,
  unverified: 11,
  noTarget: 12,
  delegated: 13,
  undecided: 14,
}
/** A dropped connection must not end a restore, which keeps reading and writing for this long. */
const restoreLimit = 5 * 60_000
const briefLimit = 10_000
/** Longer than any release, whose heavy steps can each wait an hour for the shared machine. */
const lockLimit = 6 * 60 * 60_000
let interrupted = false
let switching = false
const preparation = new AbortController()
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
  process.on(signal, () => {
    interrupted = true
    if (!switching) preparation.abort()
  })
process.umask(0o077)

function checkInterrupted() {
  requireCheck(!interrupted, "シグナルを受けて中断しました。")
}

class NoTarget extends ReleaseError {}
/** The target changed while a hold kept the release waiting. */
class Reselect extends ReleaseError {}
class Delegated extends ReleaseError {}

const safeMessage = (error: unknown) =>
  error instanceof ReleaseError ? error.message : "公開処理で予期しないエラーが発生しました。"

async function lock(
  store: ReleaseStore,
  name: "release" | "traffic",
  restoring = false,
  onBlocked?: () => Promise<void>,
) {
  const deadline = performance.now() + lockLimit
  do {
    if (!restoring) checkInterrupted()
    const release = store.lock(name)
    if (release) return release
    if (onBlocked) await onBlocked()
    await Bun.sleep(250)
  } while (performance.now() < deadline)
  throw new ReleaseError("別の公開処理の待機が上限に達しました。")
}

function observers() {
  const input = process.env.LUSTER_RELEASE_OBSERVERS
  requireCheck(input, "LUSTER_RELEASE_OBSERVERSを指定してください。")
  const values = parseJSON<Observer[]>("観測地点", input)
  requireCheck(
    Array.isArray(values) &&
      values.length &&
      values.every(
        (point) =>
          point &&
          /^[a-zA-Z0-9_-]+$/.test(point.name) &&
          /^[A-Z]{3}$/.test(point.colo) &&
          (point.ssh === undefined || /^(?:[\w.-]+@)?[a-zA-Z0-9][\w.-]*$/.test(point.ssh)),
      ) &&
      new Set(values.map(({ name }) => name)).size === values.length,
    "観測地点の指定が不正です。",
  )
  return values
}

const versionStage = (version: Version) =>
  stages.find((stage) => version.annotations?.["workers/tag"]?.endsWith(`-${stage}`))
const notStopped = (stage: (typeof stages)[number] | undefined) =>
  requireCheck(stage !== "stop", "急停止用の版が公開中です。急停止を解除してから実行してください。")

const pullText = (numbers: number[]) => numbers.map((number) => `#${number}`).join(" ") || "なし"

const publicObservers = (values: Observer[]) => values.map(({ name, colo }) => ({ name, colo }))
const holdText = (hold: Hold) => {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(hold.createdAt)) / 60_000))
  return `${minutes >= 180 ? "古い印 " : ""}${hold.id} ${minutes}分 ${JSON.stringify(hold.reason)} (${JSON.stringify(hold.by)})`
}

async function waitForHolds(store: ReleaseStore, sha: string, localFinished?: Promise<unknown>) {
  let nextNotice = 0
  let waiting: StoreLock | undefined
  try {
    while (true) {
      const unlock = await lock(store, "traffic")
      const { entries: held, revision } = store.holds()
      if (!held.length) return { unlock, waited: waiting !== undefined, revision }
      unlock.release()
      // Let local verification release its heavy wrapper before waiting on the hold.
      if (localFinished) await localFinished
      if (!waiting) {
        waiting = store.lock("waiter")
        requireCheck(waiting, "公開待機を記録できません。")
        store.deferRelease(sha)
      }
      if (Date.now() >= nextNotice) {
        console.log(`公開を保留中 ${held.map(holdText).join(" / ")}`)
        nextNotice = Date.now() + 60_000
      }
      await Bun.sleep(1_000)
    }
  } finally {
    waiting?.release()
  }
}

const pendingText = (record: ReleaseRecord) =>
  record.result === "undecided"
    ? `判断待ちの公開があります。合格にするなら bun run release --accept ${record.id} --by <名前> --reason <理由>、戻すなら bun run release --restore を実行してください。`
    : "未完了の公開があります。先に bun run release --restore を実行してください。"

const seconds = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / 100) / 10
/** Time in a queue is apart, because it depends on the other work of the machine. */
const stepText = ([name, { startedAt, ranAt, endedAt }]: [string, Step]) => {
  if (!endedAt) return `${name}=未完了`
  const wait = ranAt ? seconds(startedAt, ranAt) : 0
  return `${name}=${seconds(ranAt ?? startedAt, endedAt)}s${wait >= 1 ? `(待ち${wait}s)` : ""}`
}

type Checks = {
  passed: boolean
  summary?: string
  failures?: PageFailure[]
  rows?: unknown
  promotion?: { passed: boolean; expiresAt?: number }
}
type CheckOptions = { heavy?: boolean; cwd?: string; signal?: AbortSignal; output?: string }
type ReleaseOptions = { sha?: string; dryRun: boolean; approvals: string[]; pages: string[] }

function manualCheckDetails(record: ReleaseRecord, phase: string, checks: Checks | undefined) {
  if (phase === "restored-pages" && Array.isArray(checks?.failures))
    return publicPageFailuresText(checks.failures)
  if (phase !== "restored-edge" || !Array.isArray(checks?.rows)) return ""
  const rows = checks.rows as Awaited<ReturnType<typeof checkEdge>>["rows"]
  // failedPaths contains the public probes still missing after checkAt's retries.
  const failed = rows.flatMap((row) =>
    [row?.propagation, row?.difference].filter(
      (result) => result?.passed === false && Array.isArray(result.failedPaths),
    ),
  )
  let remainingPaths = 5
  return record.observers
    .flatMap(({ name }) => {
      const misses = failed.filter((result) => result?.name === name)
      const paths = misses.flatMap((result) => result?.failedPaths ?? [])
      if (!paths.length) return []
      const samples = paths
        .filter((path) => typeof path === "string")
        .map((path) => path.split(/[?#]/, 1)[0])
        .filter((path) => /^\/(?!\/)[\w./~-]*$/.test(path))
        .slice(0, remainingPaths)
      remainingPaths -= samples.length
      return [[name, `${paths.length}件`, ...samples].join(" ")]
    })
    .join(" / ")
}

function beforeTraffic(record: ReleaseRecord) {
  return (
    (record.result === "preparing" || record.result === "switching") &&
    !record.steps["switch-bridge"] &&
    !record.steps["switch-next"] &&
    (record.nextWriteStartedAt === null || record.nextWriteStartedAt === undefined)
  )
}

function confirmedServingVersion(record: ReleaseRecord) {
  if (!record.steps["switch-bridge"]) return undefined
  if (record.servingVersion) return record.servingVersion
  // Older journals did not record a confirmed servingVersion.
  if (record.result === "released") return record.versions.next
  if (record.result === "restored" && onlyVersion(record.allocation ?? []) === record.previous)
    return record.previous
}

class Release {
  private lastAllocation?: Allocation

  constructor(
    private readonly store: ReleaseStore,
    private readonly cloud: Cloud,
  ) {}

  private async readAllocation(record?: ReleaseRecord) {
    const allocation = (this.lastAllocation = await this.cloud.allocation())
    if (record) record.allocation = allocation
    return allocation
  }

  private async requireLive(id: string, record?: ReleaseRecord) {
    requireCheck(onlyVersion(await this.readAllocation(record)) === id, "公開中の版が想定外です。")
  }

  /** A wait can outlast other merges, so the newest eligible commit is selected again. */
  private async requireSelected(record: ReleaseRecord, live: string) {
    const { target } = await selectTarget(live)
    if (target?.sha !== record.sha) throw new Reselect("待っている間に公開する対象が変わりました。")
  }

  private async summarize(code: number, reason: string) {
    let allocation: Allocation | undefined
    try {
      allocation = await this.readAllocation()
    } catch {
      // The last known allocation can still come from a prior process's journal.
    }
    return this.summary(code, reason, allocation)
  }

  private summary(code: number, reason: string, allocation?: Allocation) {
    const current = allocation
      ? allocationText(allocation)
      : `読み取れませんでした (最後に読めた配分 ${allocationText(this.lastAllocation)})`
    const prefix =
      code === exits.unverified
        ? "切り戻し未確認"
        : code === exits.restored
          ? "切り戻し確認済み"
          : code === exits.delegated
            ? "先行実行へ引き継ぎ"
            : code === exits.undecided
              ? "判断待ち"
              : "公開停止"
    console.error(`${prefix} (終了${code}) ${reason} | 公開中 ${current}`)
    return code
  }

  private pullSummary({ sha, published, unpublished }: ReleaseRecord) {
    return `${sha.slice(0, 8)}までのPR ${pullText(published ?? [])} | 未公開のPR ${pullText(unpublished ?? [])}`
  }

  private async step<T>(
    record: ReleaseRecord,
    name: string,
    action: (timing: Step, attempt: string) => Promise<T>,
    recovery: boolean | "transient" = false,
  ) {
    if (recovery !== true) checkInterrupted()
    const timing: ReleaseRecord["steps"][string] = { startedAt: now() }
    let attempt = name
    for (let retry = 2; record.steps[attempt]; retry++) attempt = `${name}-${retry}`
    record.steps[attempt] = timing
    if (!recovery) this.store.save(record)
    let value: T
    try {
      value = await action(timing, attempt)
      timing.ok = true
    } catch (error) {
      timing.ok = false
      timing.endedAt = now()
      if (recovery !== "transient") this.trySave(record)
      throw error
    }
    timing.endedAt = now()
    if (recovery === true) this.trySave(record)
    else if (!recovery) this.store.save(record)
    return value
  }

  private trySave(record: ReleaseRecord) {
    try {
      this.store.save(record)
    } catch {
      // The last durable record still allows an explicit restore.
    }
  }

  private async runChecks(
    record: ReleaseRecord,
    phase: string,
    args: string[],
    { heavy, cwd, signal, output }: CheckOptions,
    timing: Step,
    attempt: string,
  ) {
    const result = await (heavy ? heavyCommand : command)(
      phase,
      ["bun", checksPath, phase, ...args],
      {
        cwd,
        timeout: 600_000,
        signal,
        onStart: () => {
          timing.ranAt = now()
        },
        env: {
          LUSTER_RELEASE_CHECK_DIR: output ?? this.store.runDirectory(record.id),
          LUSTER_RELEASE_CHECK_ATTEMPT: attempt,
          LUSTER_RELEASE_BRIDGE: record.versions.bridge
            ? JSON.stringify({ rollout: record.id, version: record.versions.bridge })
            : undefined,
        },
      },
    )
    const checks = result.split(/\r?\n/).filter((line) => line.startsWith("LUSTER_RELEASE_CHECKS "))
    requireCheck(checks.length === 1, `${phase}の結果を特定できません。`)
    return parseJSON<Checks>(phase, checks[0].slice("LUSTER_RELEASE_CHECKS ".length))
  }

  private verify(
    record: ReleaseRecord,
    phase: string,
    args: string[],
    { recovery = false, ...options }: CheckOptions & { recovery?: boolean } = {},
  ) {
    return this.step(
      record,
      phase,
      async (timing, attempt) => {
        const checks = await this.runChecks(record, phase, args, options, timing, attempt)
        if (!options.output) timing.checks = checks
        if (checks?.passed !== true) {
          const details = options.output
            ? manualCheckDetails(record, phase, checks)
            : checks?.summary
          throw new ReleaseError(`${phase}の確認に失敗しました。${details ? ` ${details}` : ""}`)
        }
        return checks
      },
      options.output ? "transient" : recovery,
    )
  }

  /** Returns the failures that the previous version already had. Any other one fails the check. */
  private async verifyPages(
    record: ReleaseRecord,
    phase: string,
    args: string[],
    recovery = false,
  ) {
    return this.step(
      record,
      phase,
      async (timing, attempt) => {
        const checks = await this.runChecks(record, phase, args, {}, timing, attempt)
        timing.checks = checks
        const { existing, blocking } = judgeFailures(checks.failures ?? [], record.baseline ?? [])
        requireCheck(
          !blocking.length && (checks.passed || existing.length),
          `${phase}の確認に失敗しました。 ${blocking.length ? failuresText(blocking) : (checks.summary ?? "")}`,
        )
        return existing
      },
      recovery,
    )
  }

  /** Shows what already fails on the live version, before the switch replaces it. */
  private async readBaseline(record: ReleaseRecord, pages: string[], signal: AbortSignal) {
    const { failures } = await this.verify(record, "baseline", pages, { heavy: true, signal })
    record.baseline = failures ?? []
  }

  /** Errors stay readable without the maps, so a failed upload never undoes a release. */
  private async uploadMaps(
    record: ReleaseRecord,
    checkout: string,
    rollout: string,
    signal: AbortSignal,
  ) {
    for (const name of ["sourcemaps", "sourcemaps-retry"]) {
      if (signal.aborted) break
      try {
        await this.step(
          record,
          name,
          () =>
            command(
              "非公開sourcemapの登録",
              ["bun", "run", "maps:upload", "--remote", join(rollout, "next")],
              { cwd: checkout, timeout: 20 * 60_000, signal },
            ),
          true,
        )
        return true
      } catch {
        // The second attempt sends the same files to the same keys.
      }
    }
    return false
  }

  private finish(record: ReleaseRecord, state: ReleaseRecord["result"], failure?: string) {
    const completedAt = now()
    const completed: ReleaseRecord = {
      ...record,
      completedAt,
      result: state,
      servingVersion:
        state === "released" || state === "restored"
          ? onlyVersion(record.allocation ?? [])
          : record.servingVersion,
      failure,
      elapsedFromMergeSeconds: record.mergedAt
        ? Math.max(0, Math.round((Date.parse(completedAt) - Date.parse(record.mergedAt)) / 1_000))
        : undefined,
    }
    try {
      this.store.save(completed)
    } catch {
      throw new ReleaseError("公開記録の完了を保存できませんでした。")
    }
    Object.assign(record, completed)
  }

  private async deploy(
    record: ReleaseRecord,
    target: string,
    from: string,
    trafficLock: StoreLock,
    recovery = false,
    promotion?: { result: Checks["promotion"]; bridgeConfirmedAt: number },
  ) {
    await this.requireLive(from, record)
    if (!recovery) checkInterrupted()
    let deadline: number | undefined
    if (!recovery && target === record.versions.next) {
      const expiresAt = promotion?.result?.expiresAt
      requireCheck(
        promotion?.result?.passed === true &&
          typeof expiresAt === "number" &&
          Number.isFinite(expiresAt),
        "bridgeの観測結果が有効な間にnextへの切り替えを始められませんでした。",
      )
      deadline = Math.min(expiresAt, promotion.bridgeConfirmedAt + bridgeDeadline)
      requireTrafficDeadline(deadline)
      const started = { ...record, nextWriteStartedAt: now() }
      this.store.save(started)
      record.nextWriteStartedAt = started.nextWriteStartedAt
    }
    try {
      await this.cloud.switchTo(
        target,
        `${record.id} ${record.sha}${recovery ? " restore" : ""}`,
        trafficLock.descriptor,
        deadline,
      )
    } catch (error) {
      if (error instanceof TrafficWriteNotStarted) record.nextWriteStartedAt = null
      throw error
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      const observed = onlyVersion(await this.readAllocation(record).catch(() => []))
      if (observed === target) return
      if (observed && observed !== from) break
      if (attempt < 2) await Bun.sleep(2_000)
    }
    throw new ReleaseError("配分変更後の100%を確認できません。")
  }

  private async retryAllocation(
    record: ReleaseRecord,
    deadline = performance.now() + briefLimit,
  ): Promise<Allocation> {
    while (true) {
      try {
        return await this.readAllocation(record)
      } catch (error) {
        if (performance.now() >= deadline) throw error
        await Bun.sleep(2_000)
      }
    }
  }

  private async restoreAllocation(
    record: ReleaseRecord,
    target: string,
    trafficLock: StoreLock,
    lateFrom?: string,
  ) {
    const candidates = lateFrom
      ? [lateFrom, target]
      : target === record.previous
        ? [record.previous, record.versions.bridge]
        : [record.previous, record.versions.bridge, record.versions.next]
    const deadline = performance.now() + restoreLimit
    while (true) {
      const current = onlyVersion(await this.retryAllocation(record, deadline))
      requireCheck(
        current && candidates.includes(current),
        "公開中の版が想定外です。配分を変更しませんでした。",
      )
      // A write that reported a failure can still have taken effect.
      if (current === target) return
      requireCheck(performance.now() < deadline, "切り戻し後の100%を確認できません。")
      try {
        await this.deploy(record, target, current, trafficLock, true)
        return
      } catch {
        await Bun.sleep(2_000)
      }
    }
  }

  private comparison(
    record: ReleaseRecord,
    previous: ArchivedDist,
    before: ReturnType<typeof hashes> | undefined,
    retained?: StaticManifest["next"],
    output = this.store.runDirectory(record.id),
  ) {
    const path = join(output, "restored-files.json")
    writeFileSync(path, JSON.stringify({ active: previous.activeStatic, before, retained }))
    return path
  }

  private async verifyRestored(
    record: ReleaseRecord,
    { archive, before }: { archive: ArchivedDist; before?: ArchivedDist },
    output?: string,
  ) {
    const points = observers()
    requireCheck(
      isDeepStrictEqual(record.observers, publicObservers(points)),
      "切り戻しに必要な観測地点が公開記録と一致しません。",
    )
    if (output) requireCheck(points.length === 2, "手動切り戻しの記録には2つの観測地点が必要です。")
    const retained = archive.version === record.versions.bridge ? before?.activeStatic : undefined
    const comparison = this.comparison(
      record,
      archive,
      before?.files,
      output ? { ...archive.activeStatic, ...retained } : retained,
      output,
    )
    const options = output ? { output, signal: preparation.signal } : { recovery: true }
    await this.verify(record, "restored-edge", [archive.dist, comparison], options)
    if (output) await this.verify(record, "restored-pages", [], options)
    else await this.verifyPages(record, "restored-pages", [], true)
  }

  private async restore(
    record: ReleaseRecord,
    reason: string,
    trafficLock: StoreLock,
    recheck?: { archive: ArchivedDist; before?: ArchivedDist; lateFrom?: string },
  ) {
    this.lastAllocation ??= record.allocation
    let finalAllocation: Allocation | undefined
    try {
      const { archive, before } =
        recheck ?? recoveryArchives(record, (id) => this.store.archives.read(id))
      const target = archive.version
      const unswitched = beforeTraffic(record)
      // A pending release may have to recover even when its journal cannot be updated.
      await this.step(
        record,
        "restore",
        async () => {
          if (unswitched || (recheck && !recheck.lateFrom)) await this.requireLive(target, record)
          else await this.restoreAllocation(record, target, trafficLock, recheck?.lateFrom)
        },
        true,
      )
      await this.verifyRestored(record, { archive, before })
      finalAllocation = await this.retryAllocation(record, performance.now() + restoreLimit)
      requireCheck(onlyVersion(finalAllocation) === target, "切り戻し先の版が100%ではありません。")
      this.finish(record, unswitched ? "not-started" : "restored", reason)
      return this.summary(exits.restored, reason, finalAllocation)
    } catch (error) {
      finalAllocation ??= await this.retryAllocation(record).catch(() => undefined)
      record.failure = `${reason} / ${safeMessage(error)}`
      this.trySave(record)
      return this.summary(exits.unverified, record.failure, finalAllocation)
    }
  }

  private async register(
    record: ReleaseRecord,
    rollout: string,
    previous: ArchivedDist,
    live: Version,
    latest: string,
    manifest: StaticManifest,
    secrets: string[],
    snapshots: Record<(typeof stages)[number], ReturnType<typeof hashes>>,
    local: Promise<unknown>,
    initialHoldRevision: string,
    approvals: string[],
  ) {
    const permit = async (action: () => Promise<void>) => {
      const { unlock, waited, revision } = await waitForHolds(this.store, record.sha, local)
      try {
        await this.requireLive(previous.version, record)
        if (waited || revision !== initialHoldRevision)
          await this.requireSelected(record, previous.commit)
        requireCheck((await this.cloud.latest()) === latest, "最後に登録された版が想定外です。")
        checkInterrupted()
        await action()
      } finally {
        unlock.release()
      }
    }
    let next: Version | undefined
    for (const stage of stages) {
      const dist = stageDist(rollout, stage)
      const path = configPath(dist)
      const tag = `${record.id}-${stage}`
      const message = `${record.id} ${record.sha}`
      await permit(async () => {
        await this.step(record, `upload-${stage}`, async () => {
          requireCheck(
            isDeepStrictEqual(hashes(dist), snapshots[stage]),
            "登録前にdistのSHA-256が変わりました。",
          )
          const id = await this.cloud.upload(path, tag, message, preparation.signal)
          requireCheck(
            ![record.previous, ...Object.values(record.versions)].includes(id),
            "登録した版IDが重複しました。",
          )
          record.versions[stage] = id
          this.store.save(record)
          const uploaded = await this.cloud.version(id)
          verifyUploaded(
            uploaded,
            live,
            config(path),
            secrets,
            tag,
            message,
            approvals,
            stage === "stop" ? next : undefined,
          )
          if (stage === "next") next = uploaded
          latest = id
        })
      })
      const id = record.versions[stage]!
      this.store.archives.save(
        {
          version: id,
          stage,
          commit: stage === "bridge" ? previous.commit : record.sha,
          files: snapshots[stage],
          activeStatic: stage === "bridge" ? previous.activeStatic : manifest.next,
        },
        dist,
      )
      await this.cloud.verifyDeploy(id)
    }
    await this.cloud.verifyDeploy(`${record.id}-stop`, true)
  }

  private async removeCheckout(checkout: string) {
    if (!existsSync(checkout)) return
    await command("公開用checkoutの片付け", ["git", "worktree", "remove", "--force", checkout], {
      timeout: 60_000,
    })
  }

  private async prune(record: ReleaseRecord) {
    try {
      const live = (await this.cloud.allocation()).map(({ version_id }) => version_id)
      for (const directory of this.store.prune(live, record.id)) {
        try {
          await this.removeCheckout(join(directory, "checkout"))
          for (const name of ["staged", "local-dist", "triggers.json"])
            rmSync(join(directory, name), { recursive: true, force: true })
        } catch {
          console.error("以前の公開の一時成果物を片付けられませんでした。")
        }
      }
    } catch {
      console.error("以前の公開の保管を整理できませんでした。")
    }
  }

  private async prepareAttempt(
    target: Target,
    { skipped, unpublished }: Selection,
    selecting: ReleaseRecord["steps"][string],
    previous: ArchivedDist,
    options: ReleaseOptions,
    points: Observer[],
    holdRevision: string,
  ) {
    const { sha } = target
    const record: ReleaseRecord = {
      id: `web-${sha.slice(0, 12)}-${randomUUID()}`,
      sha,
      previous: previous.version,
      versions: {},
      url: origin,
      pages: options.pages,
      observers: publicObservers(points),
      startedAt: now(),
      mergedAt: target.mergedAt,
      published: target.published,
      unpublished,
      steps: {
        select: { ...selecting, ok: true, checks: { ciRun: target.ciRun, skipped } },
      },
      result: "preparing",
      nextWriteStartedAt: null,
      allocation: this.lastAllocation,
    }
    const workspace = this.store.runDirectory(record.id)
    const checkout = join(workspace, "checkout")
    const rollout = join(workspace, "staged")
    const localDist = join(workspace, "local-dist")
    const triggers = join(workspace, "triggers.json")
    let checkoutAdded = false
    const attempt = new AbortController()
    const signal = AbortSignal.any([preparation.signal, attempt.signal])
    let baseline: Promise<void> | undefined
    let maps: Promise<boolean> | undefined
    const stopBackground = async () => {
      attempt.abort()
      await Promise.allSettled([baseline, maps])
    }
    try {
      const { live, latest, secrets } = await this.step(record, "preflight", async () => {
        await this.verify(record, "observers", [previous.dist])
        const [live, latest] = await Promise.all([
          this.cloud.version(previous.version),
          this.cloud.latest(),
        ])
        await this.requireLive(previous.version, record)
        notStopped(versionStage(live))
        const inherits = latest === live.id ? live : await this.cloud.version(latest)
        const secrets = inherits.resources.bindings
          .filter(({ type }) => type.startsWith("secret"))
          .map(({ name }) => name)
        return { live, latest, secrets }
      })
      const targetConfig = join(checkout, "wrangler.jsonc")
      await this.step(record, "checkout-and-settings", async () => {
        await command(
          "独立したcheckoutの作成",
          ["git", "worktree", "add", "--detach", checkout, sha],
          { timeout: 90_000 },
        )
        checkoutAdded = true
        requireCheck(
          (
            await command("checkoutの照合", ["git", "rev-parse", "HEAD"], { cwd: checkout })
          ).trim() === sha,
          "checkoutのSHAが指定と違います。",
        )
        measurementValues(config(targetConfig), "wrangler.jsonc")
        await this.cloud.triggers(targetConfig, triggers)
        await this.cloud.buckets(targetConfig)
        await guardChanges(live, secrets, previous, sha, targetConfig, checkout, options.approvals)
      })
      baseline = this.readBaseline(record, options.pages, signal)
      // The join before the switch reports a failure.
      baseline.catch(() => {})
      await this.step(record, "install", (timing) =>
        heavyCommand(
          "依存のインストール",
          ["bun", "install", "--frozen-lockfile", "--ignore-scripts"],
          {
            cwd: checkout,
            timeout: 600_000,
            signal,
            onStart: () => {
              timing.ranAt = now()
            },
          },
        ),
      )
      const { manifest, snapshots } = await this.step(record, "build", async (timing) => {
        await heavyCommand("公開ビルド", ["bun", "run", "deploy:dry"], {
          cwd: checkout,
          timeout: 600_000,
          signal,
          onStart: () => {
            timing.ranAt = now()
          },
          env: Object.fromEntries(
            Object.keys(process.env)
              .filter((name) => name.startsWith("VITE_"))
              .map((name) => [name, undefined]),
          ),
        })
        await command(
          "公開ファイルの照合",
          ["bun", join(checkout, "scripts/check-public-build.ts")],
          { cwd: checkout },
        )
        await command(
          "bridgeとnextの準備",
          ["bun", join(checkout, "scripts/stage-deploy.ts"), previous.dist, rollout],
          { cwd: checkout, timeout: 180_000 },
        )
        writeBridge(stageDist(rollout, "bridge"), record.id)
        const manifest = verifyStaging(rollout, previous)
        writeFileSync(
          join(rollout, "previous.json"),
          JSON.stringify({ active: previous.activeStatic, before: previous.files }),
        )
        addMeasurement(rollout)
        prepareStop(rollout)
        verifyMeasurement(rollout, config(targetConfig))
        const dist = stageDist(rollout, "next")
        await this.cloud.triggers(configPath(dist), triggers)
        await guardChanges(
          live,
          secrets,
          previous,
          sha,
          configPath(dist),
          checkout,
          options.approvals,
        )
        await command(
          "Workerの設定名の照合",
          [
            "bun",
            join(checkout, "scripts/check-worker-names.ts"),
            configPath(dist),
            "--secret-names-stdin",
          ],
          {
            cwd: checkout,
            timeout: 60_000,
            input: JSON.stringify(secrets.map((name) => ({ name }))),
          },
        )
        return {
          manifest,
          snapshots: {
            bridge: hashes(stageDist(rollout, "bridge")),
            next: hashes(dist),
            stop: hashes(stageDist(rollout, "stop")),
          },
        }
      })
      // Uploads may finish after a local failure. The join below gates all traffic changes.
      localRollout(rollout, localDist, snapshots)
      if (!options.dryRun) maps = this.uploadMaps(record, checkout, rollout, signal)
      const local = this.verify(record, "local", [localDist, ...options.pages], {
        heavy: true,
        cwd: checkout,
        signal,
      })
      // Wrangler inherits secrets from the latest registered version for all three uploads.
      const work = options.dryRun
        ? [local]
        : [
            local,
            this.register(
              record,
              rollout,
              previous,
              live,
              latest,
              manifest,
              secrets,
              snapshots,
              local,
              holdRevision,
              options.approvals,
            ),
          ]
      const results = await Promise.allSettled(work)
      const failure = results.find((result) => result.status === "rejected")
      if (failure) throw failure.reason
      await baseline
      checkInterrupted()
      if (options.dryRun) {
        await this.requireLive(previous.version, record)
        // The live version stands for a restored one. The baseline has already read its pages.
        await this.verify(record, "restored-edge", [
          previous.dist,
          this.comparison(record, previous, snapshots.next),
        ])
        await this.requireLive(previous.version, record)
        this.finish(record, "dry-run")
        console.log(
          `DRY RUN ${sha} ${record.id} | ${this.pullSummary(record)} | ${Object.entries(record.steps).map(stepText).join(" ")}`,
        )
        return exits.success
      }
      let existing: PageFailure[]
      const { unlock, waited, revision } = await waitForHolds(this.store, sha)
      try {
        await this.requireLive(previous.version, record)
        if (waited || revision !== holdRevision) await this.requireSelected(record, previous.commit)
        requireCheck(
          (await this.cloud.latest()) === record.versions.stop,
          "別の版が最後に登録されています。",
        )
        await this.cloud.triggers(configPath(stageDist(rollout, "next")), triggers)
        record.unpublished = await confirmTarget(sha)
        await this.requireLive(previous.version, record)
        checkInterrupted()
        record.result = "switching"
        this.store.save(record)
        switching = true
        try {
          let bridgeConfirmedAt = 0
          let promotion: Checks["promotion"]
          for (const [stage, from] of [
            ["bridge", previous.version],
            ["next", record.versions.bridge!],
          ] as const) {
            await this.step(record, `switch-${stage}`, async () => {
              if (stage === "next") {
                await this.cloud.triggers(configPath(stageDist(rollout, "next")), triggers)
                requireCheck(
                  (await this.cloud.latest()) === record.versions.stop,
                  "別の版が最後に登録されています。",
                )
              }
              await this.deploy(record, record.versions[stage]!, from, unlock, false, {
                result: promotion,
                bridgeConfirmedAt,
              })
              if (stage === "bridge") bridgeConfirmedAt = monotonicMs()
            })
            const args =
              stage === "bridge"
                ? [
                    JSON.stringify({
                      rollout: record.id,
                      version: record.versions.bridge,
                      confirmedAt: bridgeConfirmedAt,
                      manifestHash: sha256(JSON.stringify(manifest)),
                    }),
                  ]
                : options.pages
            const checks = await this.verify(record, stage, [
              stageDist(rollout, stage),
              rollout,
              ...args,
            ])
            if (stage === "bridge") promotion = checks.promotion
            await this.requireLive(record.versions[stage]!, record)
          }
          existing = await this.verifyPages(record, "production", [
            stageDist(rollout, "next"),
            ...options.pages,
          ])
          await this.requireLive(record.versions.next!, record)
          checkInterrupted()
          this.store.clearDeferredRelease()
          if (existing.length)
            this.finish(record, "undecided", `前の版にもある失敗 ${failuresText(existing)}`)
          else this.finish(record, "released")
          // The release is settled. A signal now only ends the map upload.
          switching = false
        } catch (error) {
          attempt.abort()
          return await this.restore(record, safeMessage(error), unlock)
        }
      } finally {
        unlock.release()
      }
      if (!(await maps)) {
        let retry = `bun run maps:upload --remote "$LUSTER_RELEASE_STORE/runs/${record.id}/sourcemaps"`
        try {
          renameSync(join(rollout, "next"), join(workspace, "sourcemaps"))
        } catch {
          retry = "登録用のファイルも残せませんでした。"
        }
        console.log(`sourcemapは未登録 ${retry}`)
      }
      if (existing.length) {
        for (const failure of existing)
          console.error(
            `新しい版でも失敗、前の版では2回のうち${failure.seen}回失敗 ${failureText(failure)}`,
          )
        return await this.summarize(exits.undecided, pendingText(record))
      }
      await this.prune(record)
      const elapsed = Math.round(
        (Date.parse(record.completedAt!) - Date.parse(record.startedAt)) / 1_000,
      )
      const mergeElapsed =
        record.elapsedFromMergeSeconds === undefined
          ? ""
          : ` | マージから ${record.elapsedFromMergeSeconds}秒`
      console.log(
        `公開成功 ${record.versions.next} ${origin} | bridge ${record.versions.bridge} | stop ${record.versions.stop} | 実行 ${elapsed}秒${mergeElapsed} | ${this.pullSummary(record)}`,
      )
      console.log(
        `bun run wrangler versions deploy --name ${worker} --version-tag "${record.id}-stop@100%" --yes`,
      )
      return exits.success
    } catch (error) {
      await stopBackground()
      if (record.result === "preparing") this.finish(record, "not-started", safeMessage(error))
      throw error
    } finally {
      await stopBackground()
      if (checkoutAdded)
        await this.removeCheckout(checkout).catch(() => {
          console.error("公開用checkoutを片付けられませんでした。")
        })
      try {
        rmSync(rollout, { recursive: true, force: true })
        rmSync(localDist, { recursive: true, force: true })
        rmSync(triggers, { force: true })
      } catch {
        console.error("一時成果物の片付けに失敗しました。")
      }
    }
  }

  async release(options: ReleaseOptions) {
    let unlock: StoreLock | undefined
    try {
      const holdWaiter = () => {
        if (!this.store.deferredRelease() || !this.store.holds().entries.length) return false
        const idle = this.store.lock("waiter")
        idle?.release()
        return !idle
      }
      unlock = await lock(this.store, "release", false, async () => {
        if (!holdWaiter()) return
        requireCheck(!options.dryRun, "停止の印を待つ公開が動いているため、dry runを始めません。")
        throw new Delegated("停止の印を待つ先行実行が、印が外れた後に対象を選び直します。")
      })
      const pending = this.store.pending()
      if (
        pending?.result === "preparing" &&
        onlyVersion(await this.retryAllocation(pending)) === pending.previous
      ) {
        this.finish(
          pending,
          "not-started",
          "配分変更前の中断後に元の版が100%であることを確認しました。",
        )
      } else requireCheck(!pending, pending ? pendingText(pending) : "")
      let requested = options.sha
      while (true) {
        const live = onlyVersion(await this.readAllocation())
        requireCheck(live, "公開中の版が単一の100%ではありません。")
        const previous = this.store.archives.read(live)
        notStopped(previous.stage)
        const latest = this.store.latestTraffic()
        requireCheck(
          !latest || confirmedServingVersion(latest) === live,
          "現在の配分が最後に確認した公開記録と一致しません。--restoreで確認してください。",
        )
        const selecting: ReleaseRecord["steps"][string] = { startedAt: now() }
        const selection = await selectTarget(previous.commit)
        selecting.endedAt = now()
        const { target, head } = selection
        if (requested && requested !== (target?.sha ?? previous.commit))
          throw new NoTarget(
            `指定したコミットは、公開できる一番新しいコミットではありません。対象 ${target?.sha ?? "なし"}`,
          )
        if (!target) {
          if (!previous.stage) notStopped(versionStage(await this.cloud.version(live)))
          if (!options.dryRun) this.store.clearDeferredRelease()
          if (head !== previous.commit && requested !== previous.commit)
            throw new NoTarget(
              `公開中より新しい、checkに合格したコミットがありません。${selection.skipped.join("、")} | 未公開のPR ${pullText(selection.unpublished)}`,
            )
          console.log(`公開済み ${previous.commit} ${live}@100% ${origin}`)
          return exits.success
        }
        const points = observers()
        // A dry run writes nothing, so it neither waits for holds nor stands in for a waiting release.
        let holdRevision = ""
        if (!options.dryRun) {
          const traffic = await waitForHolds(this.store, target.sha)
          traffic.unlock.release()
          if (traffic.waited) {
            requested = undefined
            continue
          }
          holdRevision = traffic.revision
          this.store.clearDeferredRelease()
        }
        try {
          return await this.prepareAttempt(
            target,
            selection,
            selecting,
            previous,
            options,
            points,
            holdRevision,
          )
        } catch (error) {
          if (!(error instanceof Reselect)) throw error
          requested = undefined
        }
      }
    } catch (error) {
      return this.summarize(
        error instanceof NoTarget
          ? exits.noTarget
          : error instanceof Delegated
            ? exits.delegated
            : exits.stopped,
        safeMessage(error),
      )
    } finally {
      unlock?.release()
    }
  }

  async recover() {
    const serial = await lock(this.store, "release", true)
    try {
      const traffic = await lock(this.store, "traffic", true)
      try {
        const record = this.store.pending()
        const unswitched = record && beforeTraffic(record)
        const retry = record?.result === "recovering"
        if (!record || retry || unswitched) {
          const current = onlyVersion(await this.readAllocation())
          if (unswitched && current === record.previous)
            return await this.restore(
              record,
              record.failure ?? "未完了の公開を--restoreで確認しました。",
              traffic,
            )
          const restored = this.store.latestTraffic()
          const serving = restored && confirmedServingVersion(restored)
          const late =
            current &&
            current === restored?.versions.next &&
            serving === restored.versions.bridge &&
            serving &&
            typeof restored.nextWriteStartedAt === "string"
          requireCheck(
            restored &&
              (retry ? restored.id === record.id : restored.result === "restored") &&
              current &&
              serving &&
              (current === serving || late) &&
              (!unswitched ||
                (late && record.previous === serving && record.startedAt > restored.startedAt)),
            "最後の切り戻し記録から確認できる配分がありません。配分を変更しませんでした。",
          )
          const read = (id: string) => this.store.archives.read(id)
          const archives =
            serving === restored.previous
              ? { archive: read(serving) }
              : recoveryArchives(restored, read)
          requireCheck(
            archives.archive.version === serving,
            "確認済みの版と切り戻し先が一致しません。",
          )
          notStopped(archives.archive.stage)
          await this.requireLive(current)

          // Close the unswitched release first so the previous restore can be retried after interruption.
          if (unswitched)
            this.finish(record, "not-started", "配分を変えていない後続の公開を閉じました。")
          const recovering: ReleaseRecord = {
            ...restored,
            result: "recovering",
            servingVersion: serving,
          }
          if (!retry) {
            try {
              this.store.save(recovering)
            } catch {
              throw new ReleaseError(
                "再確認を未完了として保存できません。配分を変更しませんでした。",
              )
            }
          }
          return await this.restore(
            recovering,
            restored.failure ?? "切り戻しを再確認しました。",
            traffic,
            { ...archives, lateFrom: late ? current : undefined },
          )
        }
        return await this.restore(
          record,
          record.failure ?? "未完了の公開を--restoreで確認しました。",
          traffic,
        )
      } finally {
        traffic.release()
      }
    } catch (error) {
      return this.summarize(exits.unverified, safeMessage(error))
    } finally {
      serial.release()
    }
  }

  private async manualBridge(record: ReleaseRecord) {
    const { bridge, next, stop } = record.versions
    requireCheck(
      bridge &&
        next &&
        stop &&
        new Set([record.previous, bridge, next, stop]).size === 4 &&
        confirmedServingVersion(record) === next &&
        onlyVersion(record.allocation ?? []) === next &&
        record.steps["switch-next"]?.ok === true &&
        (record.nextWriteStartedAt === undefined ||
          Number.isFinite(Date.parse(record.nextWriteStartedAt ?? ""))),
      "公開記録からnextへの切り替えを確認できません。",
    )
    const read = (id: string) => this.store.archives.read(id)
    const { archive, before } = recoveryArchives(record, read)
    const previous = read(record.previous)
    const stopped = read(stop)
    requireCheck(
      archive.version === bridge &&
        before?.version === next &&
        before.commit === record.sha &&
        stopped.stage === "stop" &&
        stopped.commit === record.sha,
      "保管版のID・commit・段が公開記録と一致しません。",
    )
    verifyArchivedBridge(previous, archive, before)
    requireCheck(
      archive.files["server/static-bridge.js"] === sha256(wrapBridge(record.id)),
      "保管したbridgeの入口が公開記録の入口と一致しません。",
    )
    const [base, uploadedBridge, uploadedNext, uploadedStop] = await Promise.all(
      [record.previous, bridge, next, stop].map((id) => this.cloud.version(id)),
    )
    const secrets = uploadedStop.resources.bindings
      .filter(({ type }) => type.startsWith("secret"))
      .map(({ name }) => name)
    const nextConfig = configPath(before.dist)
    const message = `${record.id} ${record.sha}`
    for (const [stage, version, saved] of [
      ["bridge", uploadedBridge, archive],
      ["next", uploadedNext, before],
      ["stop", uploadedStop, stopped],
    ] as const) {
      verifyUploaded(
        version,
        base,
        config(configPath(saved.dist)),
        secrets,
        `${record.id}-${stage}`,
        message,
        [],
        stage === "stop" ? uploadedNext : undefined,
      )
    }
    await guardChanges(base, secrets, previous, record.sha, nextConfig, process.cwd(), [])
    await this.cloud.triggers(nextConfig)
    await this.cloud.buckets(nextConfig)
    requireCheck(
      (await this.cloud.latest()) === stop,
      "最後に登録された版が公開記録と一致しません。",
    )
    return { archive, before, previous, stopped }
  }

  async recordRestore(id: string, by: string, reason: string) {
    const serial = this.store.lock("release")
    requireCheck(serial, "別の公開処理が公開ロックを使用中です。")
    try {
      const traffic = this.store.lock("traffic")
      requireCheck(traffic, "別の公開処理が配分ロックを使用中です。")
      let output: string | undefined
      try {
        checkInterrupted()
        const original = this.store.manualSnapshot(id)
        const record = parseJSON<ReleaseRecord>("公開の保管記録", original.record.toString("utf8"))
        requireCheck(record.id === id, "指定したIDの公開記録を照合できません。")
        if (record.result === "restored" && record.manualRecovery) {
          this.store.assertManualRecovery(record)
          console.error("切り戻し確認済み (終了10) 手動切り戻しは記録済みです。")
          return exits.restored
        }
        const requireLatest = () => {
          const pending = this.store.pending()
          requireCheck(!pending, pending ? pendingText(pending) : "")
          requireCheck(
            record.result === "released" && this.store.latestTraffic()?.id === id,
            "最後に配分を変更した公開済みの記録を指定してください。",
          )
        }
        const readDeployment = async () => {
          checkInterrupted()
          const deployment = await this.cloud.deployment()
          this.lastAllocation = deployment.versions
          requireCheck(
            deployment.id &&
              versionID.test(deployment.id) &&
              record.versions.bridge &&
              onlyVersion(deployment.versions) === record.versions.bridge,
            "公開記録のbridgeが100%のデプロイを確認できません。",
          )
          return { id: deployment.id, versions: deployment.versions }
        }
        requireLatest()
        const start = await readDeployment()
        output = mkdtempSync(join(tmpdir(), "luster-manual-restore-"))
        const evidence = await this.manualBridge(record)
        await this.verifyRestored(record, evidence, output)
        requireCheck(
          isDeepStrictEqual(await this.manualBridge(record), evidence),
          "確認中に保管した版が変わりました。",
        )
        const deployment = await readDeployment()
        requireCheck(deployment.id === start.id, "確認中にデプロイが変わりました。")
        requireLatest()
        checkInterrupted()
        const at = now()
        requireCheck(
          Date.parse(at) >= Date.parse(record.completedAt ?? ""),
          "現在時刻が公開完了時刻より前か、公開完了時刻を読めません。",
        )
        this.store.saveManualRecovery(
          {
            ...record,
            allocation: deployment.versions,
            completedAt: at,
            result: "restored",
            servingVersion: evidence.archive.version,
            failure: undefined,
            elapsedFromMergeSeconds: record.mergedAt
              ? Math.max(0, Math.round((Date.parse(at) - Date.parse(record.mergedAt)) / 1_000))
              : undefined,
            manualRecovery: {
              by,
              reason,
              at,
              deploymentId: deployment.id,
              originalSHA256: sha256(original.record),
            },
          },
          original,
        )
        return this.summary(exits.restored, "手動切り戻しを記録しました。", deployment.versions)
      } catch (error) {
        return this.summary(exits.unverified, safeMessage(error), this.lastAllocation)
      } finally {
        try {
          if (output) rmSync(output, { recursive: true, force: true })
        } catch {
          console.error("一時成果物の片付けに失敗しました。")
        } finally {
          traffic.release()
        }
      }
    } finally {
      serial.release()
    }
  }

  /** Someone decided that the failures of an undecided release are acceptable. */
  async accept(id: string, by: string, reason: string) {
    const serial = await lock(this.store, "release")
    try {
      const traffic = await lock(this.store, "traffic")
      try {
        const record = this.store.pending()
        requireCheck(
          record?.result === "undecided" && record.id === id,
          "このIDの判断待ちの公開はありません。",
        )
        await this.requireLive(record.versions.next!, record)
        record.accepted = { by, reason, at: now() }
        this.finish(record, "released", record.failure)
        await this.prune(record)
        console.log(`合格にしました ${id} ${record.versions.next}@100% ${origin}`)
        return exits.success
      } finally {
        traffic.release()
      }
    } catch (error) {
      return this.summarize(exits.stopped, safeMessage(error))
    } finally {
      serial.release()
    }
  }

  async import(version: string, sha: string, dist: string, table: string) {
    const unlock = await lock(this.store, "release")
    try {
      requireCheck(!this.store.pending(), "未完了の記録を先に切り戻してください。")
      await this.requireLive(version)
      const details = await this.cloud.version(version)
      const commits = new Set(details.annotations?.["workers/message"]?.match(/\b[a-f0-9]{40}\b/g))
      requireCheck(commits.size > 0, "公開中の版のmessageにcommitのSHAがありません。")
      requireCheck(
        commits.size === 1 && commits.has(sha),
        "公開中の版のmessageのSHAが指定commitと一致しません。",
      )
      const data = importedArchive(version, sha, dist, table, versionStage(details))
      requireCheck(
        data.stage !== "bridge" && config(configPath(dist)).main !== "static-bridge.js",
        "bridgeの旧コードのcommitは版のmessageだけでは分かりません。元のarchive.jsonとdistを回収してください。",
      )
      this.store.archives.save(data, dist)
      await this.requireLive(version)
      console.log(`取り込み確認済み ${version} ${sha}`)
      return exits.success
    } finally {
      unlock.release()
    }
  }
}

/** Who decided, and why. Both stay in the private store. */
function signature(values: { by?: string; reason?: string }) {
  const by = values.by?.trim()
  const reason = values.reason?.trim()
  requireCheck(
    reason && by && reason.length <= 1_000 && by.length <= 120,
    "--reasonと--byを指定してください。",
  )
  return { by, reason }
}

async function main() {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      "dry-run": { type: "boolean" },
      restore: { type: "boolean" },
      "record-restore": { type: "string" },
      import: { type: "boolean" },
      accept: { type: "string" },
      approve: { type: "string", multiple: true },
      page: { type: "string", multiple: true },
      target: { type: "boolean" },
      hold: { type: "boolean" },
      unhold: { type: "string" },
      holds: { type: "boolean" },
      reason: { type: "string" },
      by: { type: "string" },
    },
  })
  const mode = Object.keys(values).filter((key) =>
    [
      "dry-run",
      "restore",
      "record-restore",
      "import",
      "hold",
      "unhold",
      "holds",
      "target",
      "accept",
    ].includes(key),
  )
  requireCheck(mode.length <= 1, "モードは1つだけ指定してください。")
  if (values.target) {
    requireCheck(
      Object.keys(values).length === 1 && !positionals.length,
      "--targetに引数は指定できません。",
    )
    console.log(targetBranch)
    return exits.success
  }
  const store = localStore(process.env.LUSTER_RELEASE_STORE ?? "")
  if (values.holds || values.hold || values.unhold !== undefined) {
    requireCheck(
      !positionals.length && !values.approve && !values.page,
      "印のコマンドに公開用の引数は指定できません。",
    )
    const unlock = await lock(store, "traffic")
    try {
      const { entries: held } = store.holds()
      if (values.holds) {
        console.log(held.length ? held.map(holdText).join("\n") : "公開停止の印はありません。")
      } else if (values.hold) {
        const { by, reason } = signature(values)
        const pending = store.pending()
        const releaseIdle = store.lock("release")
        releaseIdle?.release()
        requireCheck(
          !pending || (pending.result === "preparing" && !releaseIdle),
          pending ? pendingText(pending) : "",
        )
        if (pending) {
          const wrangler = Bun.which("wrangler")
          requireCheck(wrangler, "配分確認にWranglerが必要です。")
          const current = onlyVersion(await new Cloud(wrangler, settingsPath).allocation())
          requireCheck(
            current === pending.previous,
            "公開中の版が想定外です。docs/DEPLOYMENT.mdの切り戻し手順を確認してください。",
          )
        }
        const hold = { id: randomUUID(), reason, by, createdAt: now() }
        store.saveHolds([...held, hold])
        console.log(holdText(hold))
      } else {
        const id = values.unhold
        requireCheck(
          held.some((hold) => hold.id === id),
          "指定された印はありません。",
        )
        store.saveHolds(held.filter((hold) => hold.id !== id))
        console.log(`印を解除しました ${id}`)
        const releaseIdle = store.lock("release")
        releaseIdle?.release()
        const pending = releaseIdle && store.pending()
        if (pending) console.log(pendingText(pending))
        else if (releaseIdle && store.deferredRelease())
          console.log("待機していた公開があります。bun run release を実行してください。")
      }
      return exits.success
    } finally {
      unlock.release()
    }
  }
  requireCheck(
    values.accept !== undefined ||
      values["record-restore"] !== undefined ||
      (values.reason === undefined && values.by === undefined),
    "--reasonと--byは--hold、--accept、--record-restoreで指定してください。",
  )
  const wrangler = Bun.which("wrangler")
  requireCheck(wrangler, "依存をインストールしてWranglerを使えるようにしてください。")
  const release = new Release(store, new Cloud(wrangler, settingsPath))
  if (values["record-restore"] !== undefined) {
    const { by, reason } = signature(values)
    requireCheck(
      !positionals.length && !values.page && !values.approve,
      "bun run release --record-restore <公開の記録のID> --by <名前> --reason <理由>",
    )
    return release.recordRestore(values["record-restore"], by, reason)
  }
  if (values.accept !== undefined) {
    const { by, reason } = signature(values)
    requireCheck(
      !positionals.length && !values.page && !values.approve,
      "bun run release --accept <公開の記録のID> --by <名前> --reason <理由>",
    )
    return release.accept(values.accept, by, reason)
  }
  if (values.import) {
    const [version, sha, dist, table] = positionals
    requireCheck(
      positionals.length === 4 &&
        versionID.test(version) &&
        fullSHA.test(sha) &&
        !values.page &&
        !values.approve,
      "bun run release --import <版ID> <40桁SHA> <dist> <SHA-256照合表>",
    )
    return release.import(version, sha, dist, table)
  }
  if (values.restore) {
    requireCheck(
      !positionals.length && !values.page && !values.approve,
      "--restoreに引数は指定できません。",
    )
    return release.recover()
  }
  const [sha] = positionals
  requireCheck(
    positionals.length <= 1 && (sha === undefined || fullSHA.test(sha)),
    "公開するcommitは40桁のSHAで指定してください。",
  )
  const pages = [...new Set(values.page ?? [])]
  requireCheck(
    pages.every(
      (path) => /^\/(?!\/)[a-zA-Z0-9/_.%-]*$/.test(path) && new URL(path, origin).pathname === path,
    ),
    "--pageは同一originのパスで指定してください。",
  )
  return release.release({
    sha,
    dryRun: values["dry-run"] ?? false,
    approvals: values.approve ?? [],
    pages,
  })
}

try {
  process.exitCode = await main()
} catch (error) {
  console.error(`公開停止 (終了9) ${safeMessage(error)} | 公開中 読み取れませんでした`)
  process.exitCode = exits.stopped
}
