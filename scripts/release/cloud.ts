import { writeFileSync } from "node:fs"
import { basename } from "node:path"
import { fileURLToPath } from "node:url"
import { isDeepStrictEqual } from "node:util"

import { config, configPath, measurementNames, type WorkerConfig } from "./artifacts"
import { requireTrafficDeadline, TrafficWriteNotStarted } from "./clock"
import { command, parseJSON, origin, requireCheck, versionID, worker } from "./process"

export type Allocation = { version_id: string; percentage: number }[]
type Deployment = { id?: string; versions: Allocation }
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

const trafficConfig = fileURLToPath(new URL("./traffic.json", import.meta.url))
const deploymentChild = fileURLToPath(new URL("./deployment-child.ts", import.meta.url))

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

  async deployment(): Promise<Deployment> {
    const { id, versions } = parseJSON<Deployment>(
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
    return {
      id,
      versions: versions.map(({ version_id, percentage }) => ({ version_id, percentage })),
    }
  }

  async allocation(): Promise<Allocation> {
    return (await this.deployment()).versions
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

  async triggers(settings: string, projection?: string) {
    const candidate = config(settings)
    const routes = candidate.routes as { pattern?: string; custom_domain?: boolean }[] | undefined
    requireCheck(
      routes?.some((route) => route.custom_domain && route.pattern === new URL(origin).hostname),
      "公開用custom domainが設定されていません。",
    )
    // The source config delegates assets.directory to the Vite plugin. The
    // triggers command only needs the Cloudflare routing and schedule fields.
    if (projection) {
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
    } else {
      // cronsの省略時、Wranglerは配信中のスケジュールをそのまま使って差分を出さない。
      const triggers = candidate.triggers as { crons?: string[] } | undefined
      requireCheck(
        Array.isArray(triggers?.crons) && triggers.crons.every((cron) => typeof cron === "string"),
        "保管した版に照合できるcron設定がありません。",
      )
    }
    const reply = await this.run(
      "route・cronの照合",
      ["triggers", "deploy", "--dry-run", "--show-diff"],
      45_000,
      projection ?? settings,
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

  /** Wrangler never creates a bucket here, so every one that the version uses must exist. */
  async buckets(settings: string) {
    const names = (config(settings).r2_buckets ?? []).map(({ bucket_name }) => bucket_name)
    const found = await Promise.all(
      names.map((name) =>
        command("R2バケットの読み取り", [
          this.wrangler,
          "r2",
          "bucket",
          "info",
          name,
          "--json",
          "--config",
          this.settings,
        ]).then(
          () => true,
          () => false,
        ),
      ),
    )
    const missing = found.filter((ok) => !ok).length
    requireCheck(!missing, `R2バケットがないか、読み取れません。失敗 ${missing}件`)
  }

  async upload(settings: string, tag: string, message: string, signal: AbortSignal) {
    const reply = await command(
      "バージョン登録",
      [
        this.wrangler,
        "versions",
        "upload",
        "--no-experimental-provision",
        "--tag",
        tag,
        "--message",
        message,
        "--config",
        settings,
        "--name",
        worker,
      ],
      { timeout: 300_000, signal },
    )
    const id = /Worker Version ID:\s*([a-f0-9-]{36})(?:\s|$)/.exec(reply)?.[1]
    requireCheck(id && versionID.test(id), "登録した版IDを読み取れません。")
    return id
  }

  private deployArgs(id: string, message: string, tag = false) {
    return [
      this.wrangler,
      "versions",
      "deploy",
      ...(tag ? ["--version-tag"] : []),
      `${id}@100%`,
      "--yes",
      "--message",
      message,
      "--config",
      trafficConfig,
      "--name",
      worker,
    ]
  }

  private trafficEnv() {
    const account = config(this.settings).account_id
    return {
      CLOUDFLARE_ACCOUNT_ID:
        typeof account === "string" ? account : process.env.CLOUDFLARE_ACCOUNT_ID,
    }
  }

  verifyDeploy(id: string, tag = false) {
    return command(
      "バージョン選択の照合",
      [...this.deployArgs(id, "Luster release", tag), "--dry-run"],
      {
        timeout: 40_000,
        env: this.trafficEnv(),
      },
    )
  }

  async switchTo(id: string, message: string, lockDescriptor: number, deadline?: number) {
    // Omitting logpush, observability, tail consumers and images settings keeps
    // Wrangler's non-versioned settings sync out of this traffic operation.
    const result = await command(
      "配分変更",
      [
        process.execPath,
        deploymentChild,
        deadline === undefined ? "" : String(deadline),
        ...this.deployArgs(id, message),
      ],
      {
        timeout: 60_000,
        env: this.trafficEnv(),
        lockDescriptor,
        beforeSpawn: deadline === undefined ? undefined : () => requireTrafficDeadline(deadline),
      },
    )
    if (result.trim() === "traffic-deadline-before-write") throw new TrafficWriteNotStarted()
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

type BindingDefinition = { section: string; value: Record<string, unknown> }

function configuredBindings(settings: WorkerConfig) {
  const { vars: _vars, ratelimits, ...other } = settings
  const bindings = new Map<string, BindingDefinition>()
  function visit(section: string, value: unknown) {
    if (!value || typeof value !== "object") return
    if ("binding" in value && validName(value.binding)) {
      const {
        directory: _directory,
        migrations_dir: _migrations,
        ...stable
      } = value as Record<string, unknown>
      bindings.set(value.binding, { section, value: stable })
    }
    Object.values(value).forEach((entry) => visit(section, entry))
  }
  for (const [section, value] of Object.entries(other)) visit(section, value)
  if (Array.isArray(ratelimits))
    for (const entry of ratelimits as ({ name: unknown } & Record<string, unknown>)[]) {
      requireCheck(validName(entry.name), "rate limit名が不正です。")
      bindings.set(entry.name, { section: "ratelimits", value: entry })
    }
  return bindings
}

// Match the fields reported by Worker Versions for the bindings used by this Worker.
function compareBinding(binding: Binding, definition: BindingDefinition) {
  const { section, value } = definition
  switch (section) {
    case "ratelimits":
      return (
        binding.type === "ratelimit" &&
        String(binding.namespace_id) === String(value.namespace_id) &&
        isDeepStrictEqual(binding.simple, value.simple)
      )
    case "services":
      return (
        binding.type === "service" &&
        binding.service === value.service &&
        binding.entrypoint === value.entrypoint &&
        (binding.environment ?? "production") === (value.environment ?? "production")
      )
    case "d1_databases":
      return binding.type === "d1" && (binding.database_id ?? binding.id) === value.database_id
    case "r2_buckets":
      return (
        binding.type === "r2_bucket" &&
        binding.bucket_name === value.bucket_name &&
        (binding.jurisdiction ?? "default") === (value.jurisdiction ?? "default")
      )
    default:
      return undefined
  }
}

const configuredNames = (settings: WorkerConfig, secrets: string[]) =>
  [
    ...Object.keys(settings.vars ?? {}).map((name) => `vars:${name}`),
    ...secrets.map((name) => `secrets:${name}`),
    ...[...configuredBindings(settings).keys()].map((name) => `bindings:${name}`),
  ].sort()

const varValue = (binding: Binding) => (binding.type === "json" ? binding.json : binding.text)
const deployedVars = (version: Version): Record<string, unknown> =>
  Object.fromEntries(
    version.resources.bindings
      .filter((binding) => kind(binding) === "vars")
      .map((binding) => [binding.name, varValue(binding)]),
  )
const isMeasurement = (name: string) => measurementNames.some((added) => name === added)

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
    // A live version from before these public vars must not hold up the release that adds them.
    ...after.filter(
      (name) =>
        !before.includes(name) && !(name.startsWith("vars:") && isMeasurement(name.slice(5))),
    ),
  ]
  const liveVars = deployedVars(live)
  const differs = (name: string, vars: WorkerConfig["vars"] = {}) =>
    !isDeepStrictEqual(liveVars[name], vars[name])
  // The bridge runs with the archived vars. A stale one would open purchases for as long as it runs.
  const stale = [
    ...new Set([...Object.keys(liveVars), ...Object.keys(archived.vars ?? {})]),
  ].filter((name) => !isMeasurement(name) && differs(name, archived.vars))
  requireCheck(
    !stale.length,
    `保管した前の版のvarsが公開中の版と違います。bridgeの間に設定が変わるため、承認しても公開できません。${stale.sort().join(" ")}`,
  )
  // Settings can be changed on the live version alone, such as the buyers during a contract update.
  for (const name of Object.keys(liveVars))
    if (differs(name, settings.vars)) changes.push(`vars:${name}`)
  const oldBindings = configuredBindings(archived)
  const newBindings = configuredBindings(settings)
  for (const binding of live.resources.bindings) {
    if (kind(binding) !== "bindings") continue
    const target = newBindings.get(binding.name)
    if (!target) continue
    const matches = compareBinding(binding, target)
    if (matches === false || !isDeepStrictEqual(oldBindings.get(binding.name), target)) {
      changes.push(`bindings:${binding.name}`)
    }
  }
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
  approvals: string[],
  next?: Version,
) {
  const liveBindings = new Map(base.resources.bindings.map((binding) => [binding.name, binding]))
  const bindings = configuredBindings(settings)
  const runtime = uploaded.resources.script_runtime
  const expectedRuntime = {
    ...base.resources.script_runtime,
    compatibility_date: settings.compatibility_date,
    compatibility_flags: [...(settings.compatibility_flags ?? [])].sort(),
  }
  function sameBinding(binding: Binding) {
    if (kind(binding) === "vars")
      return isDeepStrictEqual(varValue(binding), settings.vars?.[binding.name])
    const original = liveBindings.get(binding.name)
    if (kind(binding) === "secrets") return !original || isDeepStrictEqual(binding, original)
    const definition = bindings.get(binding.name)
    if (!definition) return false
    const matches = compareBinding(binding, definition)
    if (matches === false) return false
    if (!original || isDeepStrictEqual(binding, original)) return true
    return approvals.includes(`bindings:${binding.name}`)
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
