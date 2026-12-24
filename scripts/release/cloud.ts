import { writeFileSync } from "node:fs"
import { basename } from "node:path"
import { isDeepStrictEqual } from "node:util"

import { config, configPath, type WorkerConfig } from "./artifacts"
import {
  command,
  ReleaseError,
  fullSHA,
  parseJSON,
  origin,
  targetBranch,
  repository,
  requireCheck,
  versionID,
  worker,
} from "./process"

export type Allocation = { version_id: string; percentage: number }[]
type Binding = { name: string; type: string } & Record<string, unknown>
export type Version = {
  id: string
  number: number
  annotations: Record<string, string>
  resources: {
    bindings: Binding[]
    script: { handlers: string[]; etag: string }
    script_runtime: { compatibility_date: string; compatibility_flags?: string[] } & Record<
      string,
      unknown
    >
  }
}

export async function releaseHead() {
  const result = await command("releaseの先頭取得", [
    "git",
    "ls-remote",
    "--exit-code",
    "--refs",
    `https://github.com/${repository}`,
    `refs/heads/${targetBranch}`,
  ])
  const [sha, ref] = result.trimEnd().split("\t")
  requireCheck(
    fullSHA.test(sha) && ref === `refs/heads/${targetBranch}`,
    "releaseの先頭を読み取れません。",
  )
  return sha
}

const gh = async <T>(path: string, timeout?: number) =>
  parseJSON<T>(
    "GitHub",
    await command("GitHubの情報取得", ["gh", "api", `repos/${repository}/${path}`], { timeout }),
  )

type Run = {
  id: number
  run_attempt: number
  head_sha: string
  event: string
  head_branch: string
  status: string
  conclusion: string | null
}

export async function requireCI(sha: string, waitSeconds: number, checkInterrupted: () => void) {
  const deadline = performance.now() + waitSeconds * 1_000
  do {
    checkInterrupted()
    const { workflow_runs } = await gh<{ workflow_runs: Run[] }>(
      `actions/workflows/check.yml/runs?event=push&branch=${encodeURIComponent(targetBranch)}&head_sha=${sha}&per_page=1`,
      Math.max(1_000, Math.min(30_000, deadline - performance.now())),
    )
    const run = workflow_runs[0]
    requireCheck(
      run?.head_sha === sha && run.event === "push" && run.head_branch === targetBranch,
      "対象SHAのrelease pushにcheck.ymlの実行がありません。",
    )
    requireCheck(
      Number.isSafeInteger(run.id) && Number.isSafeInteger(run.run_attempt),
      "check.ymlの実行を特定できません。",
    )
    if (run.status === "completed") {
      requireCheck(run.conclusion === "success", "対象SHAのcheck.ymlが成功していません。")
      const { jobs } = await gh<{
        jobs: { id: number; name: string; status: string; conclusion: string }[]
      }>(`actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`)
      const check = jobs.filter(({ name }) => name === "check").sort((a, b) => b.id - a.id)[0]
      requireCheck(
        check?.status === "completed" && check.conclusion === "success",
        "最後のcheckジョブが成功していません。",
      )
      return run.id
    }
    if (performance.now() >= deadline) break
    await Bun.sleep(Math.min(5_000, Math.max(0, deadline - performance.now()) / 2 + 1))
  } while (performance.now() < deadline)
  throw new ReleaseError("check.ymlが待機上限までに完了しませんでした。")
}

export async function mergeTime(sha: string) {
  const pulls = await gh<
    { merge_commit_sha: string; merged_at: string | null; base: { ref: string } }[]
  >(`commits/${sha}/pulls`)
  const merged = pulls.find(
    (pr) => pr.merge_commit_sha === sha && pr.base.ref === targetBranch && pr.merged_at,
  )
  if (merged) return merged.merged_at!
  // A direct push can have a successful release workflow without an associated PR.
  return null
}

export class Cloud {
  constructor(
    private readonly wrangler: string,
    private readonly settings: string,
  ) {}

  run(label: string, args: string[], timeout?: number, settings = this.settings) {
    return command(label, [this.wrangler, ...args, "--config", settings, "--name", worker], {
      timeout,
    })
  }

  async allocation(): Promise<Allocation> {
    const { versions } = parseJSON<{ versions: Allocation }>(
      "配分",
      await this.run("配分の読み取り", ["deployments", "status", "--json"]),
    )
    requireCheck(
      Array.isArray(versions) &&
        versions.length &&
        versions.every(
          (item) => versionID.test(item.version_id) && Number.isFinite(item.percentage),
        ),
      "配分の応答が不正です。",
    )
    return versions.map(({ version_id, percentage }) => ({ version_id, percentage }))
  }

  async latest() {
    const versions = parseJSON<Version[]>(
      "版一覧",
      await this.run("版一覧の読み取り", ["versions", "list", "--json"]),
    )
    const newest = versions.reduce<Version | undefined>(
      (last, item) => (!last || item.number > last.number ? item : last),
      undefined,
    )
    requireCheck(
      newest && versionID.test(newest.id) && Number.isSafeInteger(newest.number),
      "最後に登録された版を特定できません。",
    )
    return newest.id
  }

  async version(id: string) {
    const version = parseJSON<Version>(
      "版の構成",
      await this.run("版の構成の読み取り", ["versions", "view", id, "--json"]),
    )
    requireCheck(
      version.id === id && Array.isArray(version.resources?.bindings),
      "版の構成を読み取れません。",
    )
    return version
  }

  async triggers(settings: string, projection: string) {
    const candidate = config(settings)
    const routes = candidate.routes as { pattern?: string; custom_domain?: boolean }[] | undefined
    requireCheck(
      routes?.some((route) => route.custom_domain && route.pattern === new URL(origin).hostname),
      "公開用custom domainが設定されていません。",
    )
    // The source config delegates assets.directory to the Vite plugin. The
    // triggers command only needs the Cloudflare routing and schedule fields.
    writeFileSync(
      projection,
      JSON.stringify({
        name: candidate.name,
        account_id: candidate.account_id,
        compatibility_date: candidate.compatibility_date,
        workers_dev: candidate.workers_dev,
        preview_urls: candidate.preview_urls,
        routes,
        triggers: candidate.triggers ?? { crons: [] },
      }),
    )
    const reply = await this.run(
      "route・cronの照合",
      ["triggers", "deploy", "--dry-run", "--show-diff"],
      45_000,
      projection,
    )
    requireCheck(
      reply
        .split(/\r?\n/)
        .some(
          (line) =>
            line.trim() ===
            "No changes detected to routes, custom domains, cron schedules, workers.dev, or Preview URLs.",
        ),
      "domain・cron・workers.dev・Preview URLsに差分があります。",
    )
  }

  async upload(settings: string, tag: string, message: string) {
    const reply = await this.run(
      "バージョン登録",
      ["versions", "upload", "--tag", tag, "--message", message],
      300_000,
      settings,
    )
    const id = /Worker Version ID:\s*([a-f0-9-]{36})(?:\s|$)/.exec(reply)?.[1]
    requireCheck(id && versionID.test(id), "登録した版IDを読み取れません。")
    return id
  }

  deploy(id: string, dryRun = false, tag = false) {
    return this.run(
      dryRun ? "バージョン選択の照合" : "配分変更",
      [
        "versions",
        "deploy",
        ...(tag ? ["--version-tag"] : []),
        `${id}@100%`,
        "--yes",
        "--message",
        "Luster release",
        ...(dryRun ? ["--dry-run"] : []),
      ],
      40_000,
    )
  }
}

export const onlyVersion = (allocation: Allocation) =>
  allocation.length === 1 && allocation[0].percentage === 100 ? allocation[0].version_id : undefined

export const allocationText = (allocation: Allocation | undefined) =>
  allocation?.map(({ version_id, percentage }) => `${version_id}@${percentage}%`).join(", ") ??
  "読み取れませんでした"

const validName = (name: unknown): name is string =>
  typeof name === "string" && /^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(name)
const kind = (binding: Binding) =>
  binding.type.startsWith("secret")
    ? "secrets"
    : ["plain_text", "json"].includes(binding.type)
      ? "vars"
      : "bindings"

function bindingNames(settings: WorkerConfig) {
  const { vars: _vars, ratelimits, ...other } = settings
  const names: string[] = []
  function visit(value: unknown) {
    if (!value || typeof value !== "object") return
    if ("binding" in value && validName(value.binding)) names.push(value.binding)
    Object.values(value).forEach(visit)
  }
  visit(other)
  if (Array.isArray(ratelimits))
    for (const entry of ratelimits as { name: unknown }[]) {
      requireCheck(validName(entry.name), "rate limit名が不正です。")
      names.push(entry.name)
    }
  return names
}

const configuredNames = (settings: WorkerConfig, secrets: string[]) =>
  [
    ...Object.keys(settings.vars ?? {}).map((name) => `vars:${name}`),
    ...secrets.map((name) => `secrets:${name}`),
    ...bindingNames(settings).map((name) => `bindings:${name}`),
  ].sort()

const deployedNames = (version: Version) =>
  version.resources.bindings
    .map((binding) => {
      requireCheck(validName(binding.name), "公開中のbinding名が不正です。")
      return `${kind(binding)}:${binding.name}`
    })
    .sort()

export async function guardChanges(
  live: Version,
  secrets: string[],
  previous: { dist: string; commit: string },
  sha: string,
  settingsPath: string,
  cwd: string,
  approvals: string[],
) {
  const settings = config(settingsPath)
  const archived = config(configPath(previous.dist))
  const before = deployedNames(live)
  const after = configuredNames(settings, secrets)
  const changes = [
    ...before.filter((name) => !after.includes(name)),
    ...after.filter((name) => !before.includes(name)),
  ]
  const db = await command(
    "D1マイグレーションの照合",
    ["git", "diff", "--name-only", "--no-renames", previous.commit, sha, "--", "migrations/"],
    { cwd },
  )
  for (const path of db.trim().split("\n").filter(Boolean)) {
    const name = basename(path)
    requireCheck(/^[\w.-]+$/.test(name), "D1マイグレーションのファイル名が不正です。")
    changes.push(`migration:${name}`)
  }
  const oldMigrations = archived.migrations ?? []
  const newMigrations = settings.migrations ?? []
  for (const migration of [...oldMigrations, ...newMigrations]) {
    requireCheck(/^[\w.-]+$/.test(migration.tag), "Workerマイグレーションの名前が不正です。")
    if (
      !isDeepStrictEqual(
        oldMigrations.find(({ tag }) => tag === migration.tag),
        newMigrations.find(({ tag }) => tag === migration.tag),
      )
    ) {
      changes.push(`migration:${migration.tag}`)
    }
  }
  if (
    !isDeepStrictEqual(
      oldMigrations.map(({ tag }) => tag),
      newMigrations.map(({ tag }) => tag),
    ) &&
    changes.every((name) => !name.startsWith("migration:"))
  ) {
    changes.push(...newMigrations.map(({ tag }) => `migration:${tag}`))
  }
  const names = [...new Set(changes)].sort()
  requireCheck(
    isDeepStrictEqual(names, [...new Set(approvals)].sort()),
    names.length
      ? `準備済みの承認が必要です ${names.join(" ")}`
      : "指定された承認名に一致する差分がありません。",
  )
}

export function verifyUploaded(
  uploaded: Version,
  base: Version,
  settings: WorkerConfig,
  secrets: string[],
  tag: string,
  message: string,
  next?: Version,
) {
  const liveBindings = new Map(base.resources.bindings.map((binding) => [binding.name, binding]))
  const runtime = uploaded.resources.script_runtime
  const expectedRuntime = {
    ...base.resources.script_runtime,
    compatibility_date: settings.compatibility_date,
    compatibility_flags: [...(settings.compatibility_flags ?? [])].sort(),
  }
  function sameBinding(binding: Binding) {
    if (kind(binding) === "vars")
      return isDeepStrictEqual(
        binding.type === "json" ? binding.json : binding.text,
        settings.vars?.[binding.name],
      )
    const original = liveBindings.get(binding.name)
    return !original || isDeepStrictEqual(binding, original)
  }
  requireCheck(
    isDeepStrictEqual(deployedNames(uploaded), configuredNames(settings, secrets)) &&
      uploaded.resources.bindings.every(sameBinding) &&
      isDeepStrictEqual(
        { ...runtime, compatibility_flags: [...(runtime.compatibility_flags ?? [])].sort() },
        expectedRuntime,
      ) &&
      isDeepStrictEqual(
        [...uploaded.resources.script.handlers].sort(),
        [...base.resources.script.handlers].sort(),
      ) &&
      uploaded.annotations["workers/tag"] === tag &&
      uploaded.annotations["workers/message"] === message &&
      (!next || uploaded.resources.script.etag === next.resources.script.etag),
    "登録した版の設定・コード・タグの照合に失敗しました。",
  )
}
