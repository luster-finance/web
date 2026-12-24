import { randomUUID } from "node:crypto"
import { rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { isDeepStrictEqual } from "node:util"
import { parseArgs } from "node:util"

import {
  config,
  configPath,
  hashes,
  importedArchive,
  prepareStop,
  stageDist,
  verifyStaging,
  type ArchivedDist,
  type StaticManifest,
} from "./release/artifacts"
import {
  allocationText,
  Cloud,
  guardChanges,
  mergeTime,
  onlyVersion,
  releaseHead,
  requireCI,
  verifyUploaded,
  type Allocation,
  type Version,
} from "./release/cloud"
import {
  command,
  fullSHA,
  origin,
  parseJSON,
  targetBranch,
  ReleaseError,
  repository,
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
} from "./release/store"

const settingsPath = fileURLToPath(new URL("../wrangler.jsonc", import.meta.url))
const checksPath = fileURLToPath(new URL("./release/checks.ts", import.meta.url))
const now = () => new Date().toISOString()
const exits = { success: 0, stopped: 9, restored: 10, unverified: 11, superseded: 12 }
let interrupted = false
process.on("SIGINT", () => {
  interrupted = true
})
process.on("SIGTERM", () => {
  interrupted = true
})
process.umask(0o077)

function checkInterrupted() {
  requireCheck(!interrupted, "シグナルを受けて中断しました。")
}

class Superseded extends ReleaseError {
  constructor(
    sha: string,
    readonly retry: boolean,
  ) {
    super(`新しいrelease先頭があります ${sha}`)
  }
}

const safeMessage = (error: unknown) =>
  error instanceof ReleaseError ? error.message : "公開処理で予期しないエラーが発生しました。"

async function lock(store: ReleaseStore, name: "release" | "traffic", restoring = false) {
  const deadline = performance.now() + 60 * 60_000
  do {
    if (!restoring) checkInterrupted()
    const release = store.lock(name)
    if (release) return release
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

const publicObservers = (values: Observer[]) => values.map(({ name, colo }) => ({ name, colo }))
const holdText = (hold: Hold) => {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(hold.createdAt)) / 60_000))
  return `${minutes >= 180 ? "古い印 " : ""}${hold.id} ${minutes}分 ${JSON.stringify(hold.reason)} (${JSON.stringify(hold.by)})`
}

async function waitForHolds(store: ReleaseStore, sha: string, localFinished?: Promise<unknown>) {
  let nextNotice = 0
  let waited = false
  while (true) {
    const unlock = await lock(store, "traffic")
    const { entries: held, revision } = store.holds()
    if (!held.length) return { unlock, waited, revision }
    unlock()
    // If registration encounters a hold while local verification is still running,
    // let verification release its heavy wrapper before waiting on the hold.
    if (localFinished) await localFinished
    store.deferRelease(sha)
    waited = true
    if (Date.now() >= nextNotice) {
      console.log(`公開を保留中 ${held.map(holdText).join(" / ")}`)
      nextNotice = Date.now() + 60_000
    }
    await Bun.sleep(1_000)
  }
}

type ReleaseOptions = { sha?: string; dryRun: boolean; approvals: string[]; pages: string[] }

class Release {
  private lastAllocation?: Allocation

  constructor(
    private readonly store: ReleaseStore,
    private readonly cloud: Cloud,
  ) {}

  private async readAllocation(record?: ReleaseRecord) {
    const allocation = (this.lastAllocation = await this.cloud.allocation())
    if (record) {
      record.allocation = allocation
      this.store.save(record)
    }
    return allocation
  }

  private async requireLive(id: string, record?: ReleaseRecord) {
    requireCheck(onlyVersion(await this.readAllocation(record)) === id, "公開中の版が想定外です。")
  }

  private async requireHead(sha: string, retry = false) {
    const head = await releaseHead()
    if (head !== sha) throw new Superseded(head, retry)
  }

  private async summarize(code: number, reason: string) {
    let current: string
    try {
      current = allocationText(await this.readAllocation())
    } catch {
      current = `読み取れませんでした (最後に読めた配分 ${allocationText(this.lastAllocation)})`
    }
    const prefix =
      code === exits.unverified
        ? "切り戻し未確認"
        : code === exits.restored
          ? "切り戻し確認済み"
          : "公開停止"
    console.error(`${prefix} (終了${code}) ${reason} | 公開中 ${current}`)
    return code
  }

  private async step<T>(
    record: ReleaseRecord,
    name: string,
    action: () => Promise<T>,
    recovery = false,
  ) {
    if (!recovery) checkInterrupted()
    const timing: ReleaseRecord["steps"][string] = { startedAt: now() }
    record.steps[name] = timing
    this.store.save(record)
    try {
      const value = await action()
      timing.ok = true
      return value
    } catch (error) {
      timing.ok = false
      throw error
    } finally {
      timing.endedAt = now()
      this.store.save(record)
    }
  }

  private async runChecks(
    record: ReleaseRecord,
    phase: string,
    args: string[],
    heavy: string[],
    cwd?: string,
  ) {
    const result = await command(phase, [...heavy, "bun", checksPath, phase, ...args], {
      cwd,
      timeout: 600_000,
      env: {
        LUSTER_RELEASE_CHECK_DIR: this.store.runDirectory(record.id),
      },
    })
    const checks = result.split(/\r?\n/).filter((line) => line.startsWith("LUSTER_RELEASE_CHECKS "))
    requireCheck(checks.length === 1, `${phase}の結果を特定できません。`)
    return parseJSON<unknown>(phase, checks[0].slice("LUSTER_RELEASE_CHECKS ".length))
  }

  private async verify(
    record: ReleaseRecord,
    phase: string,
    args: string[],
    heavy: string[] = [],
    cwd?: string,
    recovery = false,
  ) {
    await this.step(
      record,
      phase,
      async () => {
        const checks = await this.runChecks(record, phase, args, heavy, cwd)
        record.steps[phase].checks = checks
        requireCheck(
          typeof checks === "object" && checks && "passed" in checks && checks.passed === true,
          `${phase}の確認に失敗しました。`,
        )
      },
      recovery,
    )
  }

  private finish(record: ReleaseRecord, state: ReleaseRecord["result"], failure?: string) {
    record.completedAt = now()
    record.result = state
    record.failure = failure
    if (record.mergedAt) {
      record.elapsedFromMergeSeconds = Math.max(
        0,
        Math.round((Date.parse(record.completedAt) - Date.parse(record.mergedAt)) / 1_000),
      )
    }
    this.store.save(record)
  }

  private async deploy(record: ReleaseRecord, target: string, from: string, recovery = false) {
    await this.requireLive(from, record)
    if (!recovery) checkInterrupted()
    // Wrangler can lose its connection after applying the request. The readback decides.
    await this.cloud.deploy(target).catch(() => {})
    for (let attempt = 0; attempt < 3; attempt++) {
      const observed = onlyVersion(await this.readAllocation(record).catch(() => []))
      if (observed === target) return
      if (observed && observed !== from) break
      if (attempt < 2) await Bun.sleep(2_000)
    }
    throw new ReleaseError("配分変更後の100%を確認できません。")
  }

  private async restore(record: ReleaseRecord, reason: string) {
    try {
      await this.step(
        record,
        "restore",
        async () => {
          const current = onlyVersion(await this.readAllocation(record))
          requireCheck(
            current &&
              [record.previous, record.versions.bridge, record.versions.next].includes(current),
            "公開中の版が想定外です。配分を変更しませんでした。",
          )
          if (current !== record.previous) await this.deploy(record, record.previous, current, true)
          const points = observers()
          requireCheck(
            isDeepStrictEqual(record.observers, publicObservers(points)),
            "切り戻しに必要な観測地点が公開記録と一致しません。",
          )
          const previous = this.store.archives.read(record.previous)
          await this.verify(record, "restored-edge", [previous.dist], [], undefined, true)
          await this.verify(record, "restored-pages", [], [], undefined, true)
          await this.requireLive(previous.version, record)
        },
        true,
      )
      this.finish(record, "restored", reason)
      return this.summarize(exits.restored, reason)
    } catch (error) {
      record.failure = `${reason} / ${safeMessage(error)}`
      this.store.save(record)
      return this.summarize(exits.unverified, record.failure)
    }
  }

  private async register(
    record: ReleaseRecord,
    checkout: string,
    rollout: string,
    previous: ArchivedDist,
    live: Version,
    latest: string,
    manifest: StaticManifest,
    secrets: string[],
    snapshots: Record<(typeof stages)[number], ReturnType<typeof hashes>>,
    local: Promise<void>,
    initialHoldRevision: string,
  ) {
    const permit = async (action: () => Promise<void>) => {
      const { unlock, waited, revision } = await waitForHolds(this.store, record.sha, local)
      try {
        if (waited || revision !== initialHoldRevision) await this.requireHead(record.sha, true)
        await this.requireLive(previous.version, record)
        requireCheck((await this.cloud.latest()) === latest, "最後に登録された版が想定外です。")
        checkInterrupted()
        await action()
      } finally {
        unlock()
      }
    }
    await permit(async () => {
      await this.step(record, "sourcemaps", () =>
        command(
          "非公開sourcemapの登録",
          ["bun", "run", "maps:upload", "--remote", join(rollout, "next")],
          { cwd: checkout, timeout: 300_000 },
        ),
      )
    })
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
          const id = await this.cloud.upload(path, tag, message)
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
          commit: stage === "bridge" ? previous.commit : record.sha,
          files: snapshots[stage],
          activeStatic: stage === "bridge" ? previous.activeStatic : manifest.next,
        },
        dist,
      )
      await this.cloud.deploy(id, true)
    }
    await this.cloud.deploy(`${record.id}-stop`, true, true)
  }

  private async prepareAttempt(
    sha: string,
    previous: ArchivedDist,
    options: ReleaseOptions,
    points: Observer[],
    holdRevision: string,
  ) {
    const record: ReleaseRecord = {
      id: `web-${sha.slice(0, 12)}-${randomUUID()}`,
      sha,
      previous: previous.version,
      versions: {},
      url: origin,
      pages: options.pages,
      observers: publicObservers(points),
      startedAt: now(),
      mergedAt: null,
      steps: {},
      result: "preparing",
      allocation: this.lastAllocation,
    }
    const workspace = this.store.runDirectory(record.id)
    const checkout = join(workspace, "checkout")
    const rollout = join(workspace, "staged")
    const triggers = join(workspace, "triggers.json")
    const wrapper = process.env.LUSTER_RELEASE_HEAVY
    const heavy = wrapper ? [wrapper] : []
    let checkoutAdded = false
    try {
      const { live, latest, secrets } = await this.step(record, "preflight", async () => {
        const rawSeconds = process.env.LUSTER_RELEASE_CI_WAIT_SECONDS ?? "900"
        const seconds = Number(rawSeconds)
        requireCheck(/^\d+$/.test(rawSeconds) && seconds <= 3600, "CIの待機上限の指定が不正です。")
        record.steps.preflight.checks = { ciRun: await requireCI(sha, seconds, checkInterrupted) }
        record.mergedAt = await mergeTime(sha)
        await this.verify(record, "observers", [previous.dist])
        const [live, latest] = await Promise.all([
          this.cloud.version(previous.version),
          this.cloud.latest(),
        ])
        await this.requireLive(previous.version, record)
        const inherits = latest === live.id ? live : await this.cloud.version(latest)
        const secrets = inherits.resources.bindings
          .filter(({ type }) => type.startsWith("secret"))
          .map(({ name }) => name)
        return { live, latest, secrets }
      })
      const targetConfig = join(checkout, "wrangler.jsonc")
      await this.step(record, "checkout-and-settings", async () => {
        await command(
          "releaseの履歴取得",
          [
            "git",
            "fetch",
            "--no-tags",
            `https://github.com/${repository}`,
            `refs/heads/${targetBranch}`,
          ],
          { timeout: 120_000 },
        )
        await command("公開中のcommitの祖先確認", [
          "git",
          "merge-base",
          "--is-ancestor",
          previous.commit,
          sha,
        ]).catch(() => {
          throw new ReleaseError("公開中のcommitが指定commitの祖先であることを確認できません。")
        })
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
        config(targetConfig)
        await this.cloud.triggers(targetConfig, triggers)
        await guardChanges(live, secrets, previous, sha, targetConfig, checkout, options.approvals)
      })
      await this.step(record, "install", () =>
        command(
          "依存のインストール",
          [...heavy, "bun", "install", "--frozen-lockfile", "--ignore-scripts"],
          { cwd: checkout, timeout: 600_000 },
        ),
      )
      const { manifest, snapshots } = await this.step(record, "build", async () => {
        await command("公開ビルド", [...heavy, "bun", "run", "deploy:dry"], {
          cwd: checkout,
          timeout: 600_000,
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
        const manifest = verifyStaging(rollout, previous)
        writeFileSync(join(rollout, "previous-active.json"), JSON.stringify(previous.activeStatic))
        prepareStop(rollout)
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
      const local = this.verify(record, "local", [rollout, ...options.pages], heavy, checkout)
      // Wrangler inherits secrets from the latest registered version for all three uploads.
      const work = options.dryRun
        ? [local]
        : [
            local,
            this.register(
              record,
              checkout,
              rollout,
              previous,
              live,
              latest,
              manifest,
              secrets,
              snapshots,
              local,
              holdRevision,
            ),
          ]
      const results = await Promise.allSettled(work)
      const failure = results.find((result) => result.status === "rejected")
      if (failure) throw failure.reason
      checkInterrupted()
      if (options.dryRun) {
        this.finish(record, "dry-run")
        console.log(
          `DRY RUN ${sha} ${record.id} ${Object.entries(record.steps)
            .map(
              ([name, step]) =>
                `${name}=${step.endedAt ? (Date.parse(step.endedAt) - Date.parse(step.startedAt)) / 1_000 : 0}s`,
            )
            .join(" ")}`,
        )
        return exits.success
      }
      const { unlock, waited, revision } = await waitForHolds(this.store, sha)
      const retry = waited || revision !== holdRevision
      try {
        await this.requireHead(sha, retry)
        await this.requireLive(previous.version, record)
        requireCheck(
          (await this.cloud.latest()) === record.versions.stop,
          "別の版が最後に登録されています。",
        )
        await this.cloud.triggers(configPath(stageDist(rollout, "next")), triggers)
        await this.requireHead(sha, retry)
        await this.requireLive(previous.version, record)
        checkInterrupted()
        record.result = "switching"
        this.store.save(record)
        try {
          for (const [stage, from] of [
            ["bridge", previous.version],
            ["next", record.versions.bridge!],
          ] as const) {
            await this.step(record, `switch-${stage}`, () =>
              this.deploy(record, record.versions[stage]!, from),
            )
            await this.verify(record, stage, [stageDist(rollout, stage), rollout])
            await this.requireLive(record.versions[stage]!, record)
            if (stage === "bridge") await this.requireHead(sha)
          }
          await this.verify(record, "production", options.pages)
          await this.requireLive(record.versions.next!, record)
          checkInterrupted()
          this.store.clearDeferredRelease()
          this.finish(record, "released")
        } catch (error) {
          return await this.restore(record, safeMessage(error))
        }
      } finally {
        unlock()
      }
      const elapsed = Math.round(
        (Date.parse(record.completedAt!) - Date.parse(record.startedAt)) / 1_000,
      )
      const mergeElapsed =
        record.elapsedFromMergeSeconds === undefined
          ? ""
          : ` | マージから ${record.elapsedFromMergeSeconds}秒`
      console.log(
        `公開成功 ${record.versions.next} ${origin} | bridge ${record.versions.bridge} | stop ${record.versions.stop} | 実行 ${elapsed}秒${mergeElapsed}`,
      )
      console.log(
        `bun run wrangler versions deploy --name ${worker} --version-tag "${record.id}-stop@100%" --yes`,
      )
      return exits.success
    } catch (error) {
      if (record.result !== "switching") this.finish(record, "not-started", safeMessage(error))
      throw error
    } finally {
      if (checkoutAdded)
        await command(
          "公開用checkoutの片付け",
          ["git", "worktree", "remove", "--force", checkout],
          { timeout: 60_000 },
        ).catch(() => {})
      try {
        rmSync(rollout, { recursive: true, force: true })
      } catch {
        console.error("一時成果物の片付けに失敗しました。")
      }
    }
  }

  async release(options: ReleaseOptions) {
    let unlock: (() => void) | undefined
    try {
      unlock = await lock(this.store, "release")
      requireCheck(
        !this.store.pending(),
        "未完了の記録があります。bun run release --restore を実行してください。",
      )
      let requested = options.sha
      while (true) {
        const sha = await releaseHead()
        if (requested && requested !== sha) throw new Superseded(sha, false)
        const live = onlyVersion(await this.readAllocation())
        requireCheck(live, "公開中の版が単一の100%ではありません。")
        const previous = this.store.archives.read(live)
        if (previous.commit === sha && !options.dryRun) {
          this.store.clearDeferredRelease()
          console.log(`公開済み ${sha} ${live}@100% ${origin}`)
          return exits.success
        }
        const points = observers()
        const traffic = await waitForHolds(this.store, sha)
        traffic.unlock()
        if (traffic.waited) {
          requested = undefined
          if (sha !== (await releaseHead()) || live !== onlyVersion(await this.readAllocation()))
            continue
        }
        this.store.clearDeferredRelease()
        try {
          return await this.prepareAttempt(sha, previous, options, points, traffic.revision)
        } catch (error) {
          if (!(error instanceof Superseded) || !error.retry) throw error
          requested = undefined
        }
      }
    } catch (error) {
      return this.summarize(
        error instanceof Superseded ? exits.superseded : exits.stopped,
        safeMessage(error),
      )
    } finally {
      unlock?.()
    }
  }

  async recover() {
    const serial = await lock(this.store, "release", true)
    try {
      const traffic = await lock(this.store, "traffic", true)
      try {
        const record = this.store.pending()
        requireCheck(record, "切り戻す未完了の公開記録はありません。")
        return await this.restore(
          record,
          record.failure ?? "未完了の公開を--restoreで確認しました。",
        )
      } finally {
        traffic()
      }
    } catch (error) {
      return this.summarize(exits.unverified, safeMessage(error))
    } finally {
      serial()
    }
  }

  async import(version: string, sha: string, dist: string, table: string) {
    const unlock = await lock(this.store, "release")
    try {
      requireCheck(!this.store.pending(), "未完了の記録を先に切り戻してください。")
      await this.requireLive(version)
      const data = importedArchive(version, sha, dist, table)
      this.store.archives.save(data, dist)
      await this.requireLive(version)
      console.log(`取り込み確認済み ${version} ${sha}`)
      return exits.success
    } finally {
      unlock()
    }
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      "dry-run": { type: "boolean" },
      restore: { type: "boolean" },
      import: { type: "boolean" },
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
    ["dry-run", "restore", "import", "hold", "unhold", "holds", "target"].includes(key),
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
        const reason = values.reason?.trim()
        const by = values.by?.trim()
        requireCheck(
          reason && by && reason.length <= 1_000 && by.length <= 120,
          "--reasonと--byを指定してください。",
        )
        const pending = store.pending()
        const releaseIdle = store.lock("release")
        releaseIdle?.()
        requireCheck(
          !pending || (pending.result === "preparing" && !releaseIdle),
          "未完了の公開があります。先に bun run release --restore を実行してください。",
        )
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
        releaseIdle?.()
        if (releaseIdle && store.pending())
          console.log("未完了の公開があります。先に bun run release --restore を実行してください。")
        else if (releaseIdle && store.deferredRelease())
          console.log("待機していた公開があります。bun run release を実行してください。")
      }
      return exits.success
    } finally {
      unlock()
    }
  }
  requireCheck(
    values.reason === undefined && values.by === undefined,
    "--reasonと--byは--holdで指定してください。",
  )
  const wrangler = Bun.which("wrangler")
  requireCheck(wrangler, "依存をインストールしてWranglerを使えるようにしてください。")
  const release = new Release(store, new Cloud(wrangler, settingsPath))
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
