import { afterEach, expect, test } from "bun:test"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { localStore, type ReleaseRecord } from "../scripts/release/store"

const sha = "a".repeat(40)
const newerSha = "b".repeat(40)
const live = { sha: "c".repeat(40), pr: 1 }
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
const script = new URL("../release", import.meta.url).pathname
const fake = new URL("./fixtures/release-cli.ts", import.meta.url).pathname
const clock = new URL("./fixtures/release-clock.ts", import.meta.url).pathname
const roots: string[] = []
const running = new Set<ReturnType<typeof Bun.spawn>>()
const releaseWait = 15_000
const fixtureAccount = "d123456789abcdef0123456789abcdef"
afterEach(async () => {
  await Promise.all(
    [...running].map(async (child) => {
      child.kill("SIGTERM")
      await Promise.race([child.exited, Bun.sleep(1_000)])
      if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL")
      await child.exited
    }),
  )
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture(twoObservers = false, bucket = false) {
  const root = mkdtempSync(join(tmpdir(), "luster-release-test-"))
  roots.push(root)
  const store = join(root, "store")
  const source = join(root, "source")
  const bin = join(root, "bin")
  mkdirSync(store)
  mkdirSync(bin)
  mkdirSync(join(source, "server"), { recursive: true })
  mkdirSync(join(source, "client/_next/static/chunks"), { recursive: true })
  const files = {
    "server/index.js": "export default {}",
    "server/wrangler.json": JSON.stringify({
      name: "luster-testnet",
      main: "index.js",
      assets: { directory: "../client", binding: "ASSETS" },
      workers_dev: false,
      preview_urls: false,
      no_bundle: true,
      compatibility_date: "2026-01-01",
      vars: { QUOTE_BUYERS: "*" },
      ratelimits: [{ name: "QUOTE_LIMIT", namespace_id: "1", simple: { limit: 3, period: 60 } }],
      routes: [{ pattern: "testnet.luster.finance", custom_domain: true }],
      triggers: { crons: [] },
      ...(twoObservers && { account_id: fixtureAccount }),
      ...(bucket && { r2_buckets: [{ binding: "FILES", bucket_name: "fixture-private-bucket" }] }),
    }),
    "client/_next/static/chunks/oldchunk.js": "old",
  }
  for (const [name, content] of Object.entries(files)) writeFileSync(join(source, name), content)
  const table = join(root, "sums")
  writeFileSync(
    table,
    Object.entries(files)
      .map(([name, content]) => `${Bun.SHA256.hash(content, "hex")}  ${name}\n`)
      .join(""),
  )
  const livePath = join(root, "live-version")
  writeFileSync(livePath, id(1))
  writeFileSync(join(root, "latest-version"), "1")
  writeFileSync(join(root, "events"), "")
  const history = (...commits: { sha: string; ci?: string; pr?: number; side?: boolean }[]) =>
    writeFileSync(join(root, "history.json"), JSON.stringify(commits))
  history({ sha, pr: 2 }, live)
  for (const cli of ["bun", "gh", "git", "wrangler"]) {
    writeFileSync(
      join(bin, cli),
      `#!/bin/sh\nexec "${process.execPath}" "${fake}" "${cli}" "$@"\n`,
      { mode: 0o755 },
    )
  }
  const wrapper = join(root, "heavy")
  writeFileSync(
    wrapper,
    `#!/bin/sh
if [ "\${RELEASE_FIXTURE_TOKEN+x}\${BASH_ENV+x}" ]; then
  echo 'queue inherited the parent environment' >> "${root}/events"
fi
if [ "$HOME" ] && [ "$PLAYWRIGHT_BROWSERS_PATH" ] && [ "$WRANGLER_SEND_METRICS" = false ]; then
  echo 'queue received runtime settings' >> "${root}/events"
fi
export FAKE_ROOT="${root}" FAKE_QUEUED=1
exec "$@"
`,
    { mode: 0o755 },
  )
  let speed = 1
  function start(scenario: string, ...args: string[]) {
    return startWithClock(clock, scenario, ...args)
  }
  function startWithClock(preload: string, scenario: string, ...args: string[]) {
    const child = Bun.spawn([process.execPath, "run", "--preload", preload, script, ...args], {
      cwd: root,
      env: {
        ...process.env,
        PATH: bin,
        TMPDIR: root,
        FAKE_ROOT: root,
        FAKE_SCENARIO: scenario,
        FAKE_RESTORE: args.includes("--restore") ? "1" : "",
        FAKE_MANUAL: args.includes("--record-restore") ? "1" : "",
        LUSTER_RELEASE_STORE: store,
        LUSTER_RELEASE_OBSERVERS: JSON.stringify([
          { name: "test", colo: "TST" },
          ...(twoObservers ? [{ name: "other", colo: "OTH" }] : []),
        ]),
        LUSTER_RELEASE_HEAVY: scenario === "queue-env" ? wrapper : "",
        FAKE_CLOCK: String(speed),
        VITE_RELEASE_FIXTURE: "must not reach the release build",
        ...(scenario === "queue-env" && {
          RELEASE_FIXTURE_TOKEN: crypto.randomUUID(),
          BASH_ENV: join(root, "unused-shell-startup"),
          PLAYWRIGHT_BROWSERS_PATH: join(root, "browsers"),
        }),
      },
      stdout: "pipe",
      stderr: "pipe",
    })
    if (["signal", "hangup", "crash"].includes(scenario))
      writeFileSync(join(root, "release-pid"), String(child.pid))
    running.add(child)
    void child.exited.then(() => running.delete(child))
    const result = Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]).then(([code, out, err]) => ({ code, out, err }))
    return { child, result }
  }
  function run(scenario: string, ...args: string[]) {
    return start(scenario, ...args).result
  }
  return {
    run,
    start,
    startWithClock,
    root,
    source,
    table,
    store,
    history,
    clock: (factor: number) => {
      speed = factor
    },
    mapsPid: () => {
      const path = join(root, "maps-pid")
      return existsSync(path) ? Number(readFileSync(path, "utf8")) : 0
    },
    /** The last release record written to the store. */
    record: () => {
      const runs = join(store, "runs")
      const records = readdirSync(runs).map((run) =>
        JSON.parse(readFileSync(join(runs, run, "release.json"), "utf8")),
      )
      return records.sort((a, b) => a.startedAt.localeCompare(b.startedAt)).at(-1)
    },
    resume: () => writeFileSync(join(root, "continue"), ""),
    pauseUpload: () => writeFileSync(join(root, "pause-upload"), ""),
    uploadPaused: () => existsSync(join(root, "upload-paused")),
    resumeUpload: () => writeFileSync(join(root, "continue-upload"), ""),
    liveVersion: (version: string) => writeFileSync(livePath, version),
    live: () => readFileSync(livePath, "utf8"),
    events: () => readFileSync(join(root, "events"), "utf8").trim().split("\n").filter(Boolean),
  }
}

async function prepared(twoObservers = false, bucket = false) {
  const f = fixture(twoObservers, bucket)
  expect(await f.run("", "--import", id(1), "c".repeat(40), f.source, f.table)).toMatchObject({
    code: 0,
  })
  return f
}

const manualArgs = (id: string) => [
  "--record-restore",
  id,
  "--by",
  "operator",
  "--reason",
  "manual",
]

async function manualRecovery(bucket = false) {
  const f = await prepared(true, bucket)
  expect(await f.run("")).toMatchObject({ code: 0 })
  const record: ReleaseRecord = f.record()
  const run = join(f.store, "runs", record.id)
  const path = join(run, "release.json")
  const original = readFileSync(path)
  f.liveVersion(record.versions.bridge!)
  const events = f.events().length
  return {
    ...f,
    path,
    original,
    released: record,
    runDirectory: run,
    backup: join(run, "release.before-manual-restore.json"),
    args: manualArgs(record.id),
    checks: () =>
      f
        .events()
        .slice(events)
        .filter((event) => event.startsWith("check restored-")),
    writes: () =>
      f
        .events()
        .slice(events)
        .filter((event) => /^(deploy|upload|maps)/.test(event)),
  }
}

test(
  "record-restore leaves no copy of the settings after SIGKILL",
  async () => {
    const f = await manualRecovery()
    const filesWithAccount = () =>
      readdirSync(f.root, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name))
        .filter((path) => readFileSync(path).includes(fixtureAccount))
        .sort()
    const before = filesWithAccount()
    expect(before.length).toBeGreaterThan(0)
    const paused = f.start("manual-kill-restored-edge", ...f.args)
    await eventually(() => existsSync(join(f.root, "manual-paused")))
    paused.child.kill("SIGKILL")
    f.resume()
    expect([137, null]).toContain((await paused.result).code)
    expect(filesWithAccount()).toEqual(before)
    expect(readFileSync(f.path)).toEqual(f.original)
  },
  releaseWait,
)

test(
  "record-restore reports an R2 read failure without the bucket name",
  async () => {
    const f = await manualRecovery(true)
    const { code, out, err } = await f.run("manual-bucket-missing", ...f.args)
    expect(code).toBe(11)
    expect(err).toContain("R2バケット")
    expect(out + err).not.toContain("fixture-private-bucket")
    expect(readFileSync(f.path)).toEqual(f.original)
    expect(existsSync(f.backup)).toBe(false)
  },
  releaseWait,
)

for (const wasRecorded of [false, true]) {
  test(
    `record-restore rejects a writable original on ${wasRecorded ? "recheck" : "reuse"}`,
    async () => {
      const f = await manualRecovery()
      if (wasRecorded) {
        expect(await f.run("", ...f.args)).toMatchObject({ code: 10 })
        chmodSync(f.backup, 0o600)
      } else writeFileSync(f.backup, f.original, { mode: 0o600 })
      const before = readFileSync(f.path)
      expect(await f.run("", ...f.args)).toMatchObject({ code: 11 })
      expect(readFileSync(f.path)).toEqual(before)
      expect(readFileSync(f.backup)).toEqual(f.original)
      expect(statSync(f.backup).mode & 0o777).toBe(0o600)
    },
    releaseWait,
  )
}

test(
  "record-restore leaves check diagnostics out of the record and logs",
  async () => {
    const f = await manualRecovery()
    const failed = await f.run("diagnostics-failure", ...f.args)
    expect(failed.code).toBe(11)
    expect(failed.err).not.toContain(fixtureAccount)
    expect(readFileSync(f.path)).toEqual(f.original)
    expect(await f.run("diagnostics-success", ...f.args)).toMatchObject({ code: 10 })
    expect(readFileSync(f.path, "utf8")).not.toContain(fixtureAccount)
  },
  releaseWait,
)

for (const phase of ["page", "edge"] as const) {
  test(
    `record-restore names the failed ${phase} without publishing private diagnostics`,
    async () => {
      const f = await manualRecovery()
      const { code, err, out } = await f.run(`diagnostic-${phase}`, ...f.args)
      expect(code).toBe(11)
      if (phase === "page") {
        expect(err).toContain("chromium pc market console.error Failed to fetch")
        expect(err).toContain("chromium pc profile http HTTP 503")
        expect(f.checks()).toEqual(["check restored-edge", "check restored-pages"])
      } else {
        expect(err).toContain("test 1件")
        expect(err).toContain("other 7件")
        for (const path of ["/profile", ...[1, 2, 3, 4].map((n) => `/chunks/0${n}.js`)])
          expect(err).toContain(path)
        expect(err).not.toContain("/chunks/05.js")
        expect(f.checks()).toEqual(["check restored-edge"])
      }
      for (const value of [
        fixtureAccount,
        "fixture-private-setting",
        "fixture-private-bucket",
        "fixture-observer.example.invalid",
        "fixture-query",
      ])
        expect(err + out).not.toContain(value)
      expect(readFileSync(f.path)).toEqual(f.original)
      expect(existsSync(f.backup)).toBe(false)
      expect(
        readdirSync(f.root).filter((name) => name.startsWith("luster-manual-restore-")),
      ).toEqual([])
    },
    releaseWait,
  )
}

test(
  "record-restore stops when the archived config cannot require a cron comparison",
  async () => {
    const f = await manualRecovery()
    const next = join(f.store, "versions", f.released.versions.next!)
    const file = "server/wrangler.json"
    const settingsPath = join(next, "dist", file)
    const settings = JSON.parse(readFileSync(settingsPath, "utf8"))
    delete settings.triggers
    const source = JSON.stringify(settings)
    const archivePath = join(next, "archive.json")
    const archive = JSON.parse(readFileSync(archivePath, "utf8"))
    archive.files[file] = Bun.SHA256.hash(source, "hex")
    writeFileSync(settingsPath, source)
    writeFileSync(archivePath, JSON.stringify(archive))
    expect(await f.run("", ...f.args)).toMatchObject({
      code: 11,
      err: expect.stringContaining("cron設定"),
    })
    expect(readFileSync(f.path)).toEqual(f.original)
    expect(existsSync(f.backup)).toBe(false)
  },
  releaseWait,
)

test(
  "record-restore saves the verified bridge and preserves holds, original bytes and restore compatibility",
  async () => {
    const f = await manualRecovery()
    for (const reason of ["first hold", "second hold"])
      expect(await f.run("", "--hold", "--by", "operator", "--reason", reason)).toMatchObject({
        code: 0,
      })
    const holds = readFileSync(join(f.store, "holds.json"))
    expect(await f.run("", ...f.args)).toMatchObject({ code: 10 })
    const saved = readFileSync(f.path)
    const restored = f.record()
    expect(restored).toMatchObject({
      id: f.released.id,
      result: "restored",
      servingVersion: f.released.versions.bridge,
      manualRecovery: {
        by: "operator",
        reason: "manual",
        at: restored.completedAt,
        deploymentId: id(100),
        originalSHA256: Bun.SHA256.hash(f.original, "hex"),
      },
    })
    expect(readFileSync(f.backup)).toEqual(f.original)
    expect(statSync(f.backup).mode & 0o222).toBe(0)
    expect(readFileSync(join(f.store, "holds.json"))).toEqual(holds)
    expect(await f.run("", ...f.args)).toMatchObject({
      code: 10,
      err: expect.stringContaining("記録済み"),
    })
    expect(readFileSync(f.path)).toEqual(saved)
    expect(f.checks()).toEqual(["check restored-edge", "check restored-pages"])
    expect(await f.run("", "--restore")).toMatchObject({ code: 10 })
    expect(readFileSync(f.backup)).toEqual(f.original)
    f.history({ sha: newerSha, pr: 3 }, { sha, pr: 2 }, live)
    expect(await f.run("check-dry-bridge", "--dry-run", newerSha)).toMatchObject({ code: 0 })
    expect(f.record()).toMatchObject({ previous: f.released.versions.bridge, published: [2, 3] })
    expect(f.writes()).toEqual([])
  },
  releaseWait,
)

const withdrawnChunk = "client/_next/static/chunks/aaaaaaaa.js"

function carriedChunks(store: string, record: ReleaseRecord) {
  return [record.versions.bridge!, record.versions.next!].map((version) => {
    const chunk = join(store, "versions", version, "dist", withdrawnChunk)
    return existsSync(chunk) ? readFileSync(chunk, "utf8") : null
  })
}

for (const serving of ["bridge", "previous"] as const) {
  test(
    `record-restore staging a revert from ${serving} demonstrates which chunks survive`,
    async () => {
      const f = await manualRecovery()
      expect(await f.run("", ...f.args)).toMatchObject({ code: 10 })
      const revert = { sha: newerSha, pr: 3 }
      if (serving === "previous") {
        const record: ReleaseRecord = f.record()
        f.liveVersion(record.previous)
        localStore(f.store).save({
          ...record,
          servingVersion: record.previous,
          allocation: [{ version_id: record.previous, percentage: 100 }],
        })
      }
      f.history(revert, { sha, pr: 2 }, live)
      expect(await f.run("revert-tree", revert.sha)).toMatchObject({ code: 0 })
      const reverted: ReleaseRecord = f.record()
      expect(reverted.previous).toBe(
        serving === "bridge" ? f.released.versions.bridge! : f.released.previous,
      )
      expect(carriedChunks(f.store, reverted)).toEqual(
        serving === "bridge" ? [sha, sha] : [null, null],
      )
      const archive = localStore(f.store).archives.read(reverted.versions.next!)
      expect(Object.keys(archive.activeStatic)).toEqual(["chunks/oldchunk.js"])
      if (serving === "bridge") {
        const later = { sha: "d".repeat(40), pr: 4 }
        f.history(later, revert, { sha, pr: 2 }, live)
        expect(await f.run("", later.sha)).toMatchObject({ code: 0 })
        expect(carriedChunks(f.store, f.record())).toEqual([sha, sha])
      }
    },
    releaseWait,
  )
}

for (const [scenario, version] of [
  ["next", id(3)],
  ["previous", id(1)],
  ["unknown", id(9)],
  ["split", id(2)],
  ["missing-deployment-id", id(2)],
] as const) {
  test(
    `record-restore rejects ${scenario} live without writing`,
    async () => {
      const f = await manualRecovery()
      f.liveVersion(version)
      expect(await f.run(scenario, ...f.args)).toMatchObject({ code: 11 })
      expect(readFileSync(f.path)).toEqual(f.original)
      expect(existsSync(f.backup)).toBe(false)
      expect(f.checks()).toEqual([])
      expect(f.writes()).toEqual([])
    },
    releaseWait,
  )
}

for (const scenario of [
  "changed-deployment",
  "changed-settings-after",
  "changed-holds",
  "changed-record",
  "changed-settings",
  "changed-secret-names",
  "drifted-migrations",
  "untracked-upload",
  "one-observer-failed",
  "one-page-failed",
  "one-file-failed",
  "manual-save-fails",
]) {
  test(
    `record-restore stops on ${scenario}`,
    async () => {
      const f = await manualRecovery()
      if (scenario === "changed-holds")
        expect(await f.run("", "--hold", "--by", "operator", "--reason", "hold")).toMatchObject({
          code: 0,
        })
      const holds =
        scenario === "changed-holds" ? readFileSync(join(f.store, "holds.json")) : undefined
      expect(await f.run(scenario, ...f.args)).toMatchObject({ code: 11 })
      expect(readFileSync(f.path)).toEqual(
        scenario === "changed-record" ? Buffer.concat([f.original, Buffer.from("\n")]) : f.original,
      )
      expect(existsSync(f.backup)).toBe(false)
      if (holds)
        expect(readFileSync(join(f.store, "holds.json"))).toEqual(
          Buffer.concat([holds, Buffer.from("\n")]),
        )
      expect(f.writes()).toEqual([])
    },
    releaseWait,
  )
}

for (const scenario of [
  "older",
  "unfinished",
  "wrong-code",
  "wrong-entry",
  "extra-module",
  "missing-static",
  "wrong-static",
  "bad-next-time",
]) {
  test(
    `record-restore rejects ${scenario} stored evidence`,
    async () => {
      const f = await manualRecovery()
      if (scenario === "older" || scenario === "unfinished") {
        const store = localStore(f.store)
        store.save({
          ...f.released,
          id: `web-${sha.slice(0, 12)}-${id(88)}`,
          startedAt: "2030-01-01T00:00:00Z",
          result: scenario === "older" ? "released" : "preparing",
        })
      }
      if (
        ["wrong-code", "wrong-entry", "extra-module", "missing-static", "wrong-static"].includes(
          scenario,
        )
      ) {
        const bridge = join(f.store, "versions", f.released.versions.bridge!)
        const file =
          scenario === "wrong-code"
            ? "server/index.js"
            : scenario === "wrong-entry"
              ? "server/static-bridge.js"
              : scenario === "extra-module"
                ? "worker-entry.js"
                : withdrawnChunk
        const archivePath = join(bridge, "archive.json")
        const archive = JSON.parse(readFileSync(archivePath, "utf8"))
        if (scenario === "missing-static") {
          rmSync(join(bridge, "dist", file))
          delete archive.files[file]
        } else {
          const source =
            scenario === "wrong-entry"
              ? 'export default { fetch() { return new Response("ok") } }'
              : "changed bytes"
          writeFileSync(join(bridge, "dist", file), source)
          archive.files[file] = Bun.SHA256.hash(source, "hex")
        }
        writeFileSync(archivePath, JSON.stringify(archive))
      }
      if (scenario === "bad-next-time")
        writeFileSync(f.path, JSON.stringify({ ...f.released, nextWriteStartedAt: "" }))
      const before = readFileSync(f.path)
      expect(await f.run("", ...f.args)).toMatchObject({ code: 11 })
      expect(readFileSync(f.path)).toEqual(before)
      expect(existsSync(f.backup)).toBe(false)
      expect(f.checks()).toEqual([])
      expect(f.writes()).toEqual([])
    },
    releaseWait,
  )
}

for (const name of ["release", "traffic"] as const) {
  test(
    `record-restore stops while the ${name} lock is held`,
    async () => {
      const f = await manualRecovery()
      const held = localStore(f.store).lock(name)!
      try {
        expect(await f.run("", ...f.args)).toMatchObject({
          code: 9,
          err: expect.stringContaining("別の公開処理"),
        })
        expect(readFileSync(f.path)).toEqual(f.original)
        expect(existsSync(f.backup)).toBe(false)
        expect(f.writes()).toEqual([])
      } finally {
        held.release()
      }
    },
    releaseWait,
  )
}

for (const stage of [
  "before-checks",
  "restored-edge",
  "restored-pages",
  "after-checks",
  "before-backup",
  "before-replace",
  "after-replace",
]) {
  test(
    `record-restore can be rerun after interruption at ${stage}`,
    async () => {
      const f = await manualRecovery()
      const interrupted = f.start(`manual-kill-${stage}`, ...f.args)
      if (!["before-backup", "before-replace", "after-replace"].includes(stage)) {
        await eventually(() => existsSync(join(f.root, "manual-paused")))
        interrupted.child.kill(stage === "restored-edge" ? "SIGTERM" : "SIGKILL")
        f.resume()
      }
      expect([11, 137, null]).toContain((await interrupted.result).code)
      if (stage !== "after-replace") expect(readFileSync(f.path)).toEqual(f.original)
      else expect(f.record().result).toBe("restored")
      if (stage === "before-replace" || stage === "after-replace")
        expect(readFileSync(f.backup)).toEqual(f.original)
      else expect(existsSync(f.backup)).toBe(false)
      expect(await f.run("", ...f.args)).toMatchObject({ code: 10 })
      expect(readFileSync(f.backup)).toEqual(f.original)
      expect(
        readdirSync(f.runDirectory).filter((name) => name.includes("before-manual-restore")),
      ).toEqual(["release.before-manual-restore.json"])
      expect(readdirSync(f.runDirectory).some((name) => name.startsWith(".manual-restore-"))).toBe(
        false,
      )
      expect(f.writes()).toEqual([])
    },
    releaseWait,
  )
}

test("import requires the live version's message to identify the supplied commit", async () => {
  const f = fixture()
  expect(
    await f.run("import-no-sha", "--import", id(1), "c".repeat(40), f.source, f.table),
  ).toMatchObject({
    code: 9,
    err: expect.stringContaining("messageにcommitのSHAがありません"),
  })
  expect(await f.run("", "--import", id(1), "d".repeat(40), f.source, f.table)).toMatchObject({
    code: 9,
    err: expect.stringContaining("指定commitと一致しません"),
  })
  expect(readdirSync(join(f.store, "versions"))).toEqual([])
  expect(f.events()).toEqual([])
}, 25_000)

const cases = [
  ["success", 0, 3, [2, 3]],
  ["github-flaky", 0, 3, [2, 3]],
  ["manifest-only", 0, 3, [2, 3]],
  ["local-wrangler-scratch", 0, 3, [2, 3]],
  ["bridge-fails", 10, 1, [2, 1]],
  ["next-fails", 10, 2, [2, 3, 2]],
  ["pages-fail", 10, 2, [2, 3, 2]],
  ["signal", 10, 1, [2, 1]],
  ["hangup", 10, 1, [2, 1]],
  ["deploy-fails-after-write", 10, 1, [2, 1]],
  ["journal-fails", 11, 2, [2, 3, 2]],
  ["restored-foreign", 11, 9, [2, 1]],
  ["latest-moved", 10, 1, [2, 1]],
  ["restore-read-outage", 10, 1, [2, 1]],
  ["restore-write-outage", 10, 1, [2, 1, 1, 1, 1, 1, 1, 1]],
  ["restore-reports-failure", 10, 1, [2, 1]],
  ["head-advances", 0, 3, [2, 3]],
  ["head-advances-after-bridge", 0, 3, [2, 3]],
  ["foreign", 11, 9, [2]],
  ["target-removed", 9, 1, []],
  ["measurement-missing", 9, 1, []],
  ["local-fails", 9, 1, []],
  ["baseline-fails", 9, 1, []],
  ["known-failure", 14, 3, [2, 3]],
  ["new-failure", 10, 2, [2, 3, 2]],
  ["more-failures", 10, 2, [2, 3, 2]],
  ["maps-fail", 0, 3, [2, 3]],
  ["maps-flaky", 0, 3, [2, 3]],
  ["maps-slow", 0, 3, [2, 3]],
  ["maps-hang", 10, 1, [2, 1]],
] as const

for (const [scenario, code, end, moves] of cases) {
  test(`release: ${scenario}`, async () => {
    const f = await prepared()
    // The outages last about 12 seconds.
    if (scenario.startsWith("restore-")) f.clock(20)
    const result = await f.run(scenario, sha)
    expect(result).toMatchObject({ code })
    expect(f.live()).toBe(id(end))
    const writes = written(f)
    const maps = f.events().filter((row) => row === "maps").length
    const uploads = writes.filter((row) => row.startsWith("upload "))
    if (moves.length || ["local-fails", "target-removed", "baseline-fails"].includes(scenario)) {
      expect(uploads.map((row) => row.split("-").at(-1))).toEqual(["bridge", "next", "stop"])
      expect(new Set(uploads.map((row) => row.slice(0, row.lastIndexOf("-")))).size).toBe(1)
      expect(writes.slice(0, 3)).toEqual(uploads)
    }
    if (scenario === "measurement-missing") {
      expect([maps, ...writes]).toEqual([0])
      expect(result.err).toContain("GA4_MEASUREMENT_ID GA4_FRAME_ORIGIN")
    }
    if (scenario.startsWith("maps-")) {
      expect(maps).toBe(["maps-fail", "maps-flaky"].includes(scenario) ? 2 : 1)
      expect(result.out.includes("sourcemapは未登録")).toBe(scenario === "maps-fail")
    }
    if (scenario === "maps-fail") {
      const kept = join(f.store, "runs", f.record().id, "sourcemaps")
      expect(readdirSync(kept, { recursive: true })).toContain(".wrangler/client-errors/build.json")
    }
    if (scenario === "maps-hang") {
      expect(() => process.kill(f.mapsPid(), 0)).toThrow()
      expect(await f.run("", sha)).toMatchObject({ code: 0 })
    }
    if (scenario === "new-failure") expect(result.err).toContain("console.error new")
    if (scenario === "more-failures") expect(result.err).toContain("old 3件(前の版2件)")
    if (scenario === "head-advances") {
      expect(uploads.every((row) => row.includes(sha.slice(0, 12)))).toBe(true)
      expect(f.record()).toMatchObject({ sha, published: [2], unpublished: [9] })
    }
    expect(writes.filter((row) => row.startsWith("deploy "))).toEqual(
      moves.map((n) => `deploy ${id(n)}`),
    )
    if (code === 11) expect(result.err).toContain(`${id(end)}@100%`)
    if (scenario === "foreign") {
      expect((await f.run("", "--restore")).code).toBe(11)
      expect((await f.run("", "--hold", "--reason", "検証", "--by", "試験")).code).toBe(9)
      expect(written(f)).toEqual(writes)
      expect(f.live()).toBe(id(9))
    }
    if (scenario === "journal-fails") {
      expect(f.record().result).toBe("switching")
      expect(f.events()).toContain("check restored-pages")
    }
  }, 25_000)
}

const unusable = ["running", "cancelled", "failure", "job-failure", "none"]

test.each(unusable)(
  "a head whose check is %s leaves the previous passing commit",
  async (ci) => {
    const f = await prepared()
    f.history({ sha: newerSha, ci, pr: 3 }, { sha, pr: 2 }, live)
    const result = await f.run("")
    expect(result).toMatchObject({ code: 0, out: expect.stringContaining("未公開のPR #3") })
    expect(f.live()).toBe(id(3))
    expect(f.record()).toMatchObject({ sha, published: [2], unpublished: [3] })
  },
  25_000,
)

test.each([
  ["the live commit", [live]],
  ["older than the live commit", [{ ...live, ci: "none" }, { sha: "d".repeat(40) }]],
])(
  "nothing is published when the newest passing commit is %s",
  async (_name, tail) => {
    const f = await prepared()
    for (const ci of unusable) {
      f.history({ sha: newerSha, ci, pr: 3 }, ...tail)
      expect(await f.run("")).toMatchObject({ code: 12, err: expect.stringContaining("bbbbbbbb") })
    }
    expect(f.events()).toEqual([])
    expect(f.live()).toBe(id(1))
  },
  25_000,
)

const side = (digit: string, pr: number) => ({ sha: digit.repeat(40), pr, side: true })

test("a pull request merged through another one is published with it", async () => {
  const f = await prepared()
  f.history({ sha, pr: 4 }, side("1", 3), side("2", 2), live)
  expect(await f.run("")).toMatchObject({ code: 0 })
  expect(f.record()).toMatchObject({ sha, published: [2, 3, 4], unpublished: [] })
}, 25_000)

test("a pull request merged through an unpublished one stays unpublished", async () => {
  const f = await prepared()
  const waiting = [{ sha: newerSha, ci: "running", pr: 5 }, side("1", 4)]
  f.history(...waiting, live)
  expect(await f.run("")).toMatchObject({
    code: 12,
    err: expect.stringContaining("未公開のPR #4 #5"),
  })
  expect(f.events()).toEqual([])
  f.history(...waiting, { sha, pr: 3 }, side("2", 2), live)
  expect(await f.run("")).toMatchObject({ code: 0 })
  expect(f.record()).toMatchObject({ sha, published: [2, 3], unpublished: [4, 5] })
}, 25_000)

test("a live commit outside the branch's history blocks the release", async () => {
  const f = await prepared()
  f.history({ sha }, { sha: "d".repeat(40) })
  expect(await f.run("")).toMatchObject({ code: 9 })
  expect(f.events()).toEqual([])
}, 25_000)

test("a restore gives up after its time limit and reports the last known allocation", async () => {
  const f = await prepared()
  f.clock(150)
  const start = performance.now()
  expect(await f.run("restore-never-reads", sha)).toMatchObject({
    code: 11,
    err: expect.stringContaining(`${id(2)}@100%`),
  })
  // Five minutes on the faster clock.
  expect(performance.now() - start).toBeGreaterThan(2_000)
  f.clock(1)
  expect(f.record().result).toBe("switching")
}, 25_000)

test("a write that never succeeds ends the restore at its time limit", async () => {
  const f = await prepared()
  const preload = join(f.root, "restore-clock.ts")
  writeFileSync(
    preload,
    `
let now = 0
const checkpoints = [100_000, 200_000, 299_999, 300_000]
performance.now = () => now
Bun.sleep = async () => {
  const next = checkpoints.shift()
  if (next === undefined) throw new Error("Restore slept past its deadline")
  now = next
}
`,
  )
  const result = await f.startWithClock(preload, "restore-fails", sha).result
  const restoreWrites = written(f).filter((row) => row === `deploy ${id(1)}`)
  // One write at time zero and one at each checkpoint before five minutes.
  expect(restoreWrites).toHaveLength(4)
  expect(result.code).toBe(11)
  expect(result.err).toContain("切り戻し後の100%を確認できません。")
  expect(result.err).toContain(`${id(2)}@100%`)
  expect(f.live()).toBe(id(2))
}, 25_000)

test("a queued release outlasts one that takes over an hour, then selects again", async () => {
  const f = await prepared()
  const preload = join(f.root, "queue-clock.ts")
  const waited = join(f.root, "waited-over-an-hour")
  writeFileSync(
    preload,
    `
import { existsSync, writeFileSync } from "node:fs"

const waited = ${JSON.stringify(waited)}
const sleep = Bun.sleep
let now = 0
performance.now = () => now
Bun.sleep = async () => {
  if (now === 0) {
    now = 61 * 60_000
    return
  }
  if (!existsSync(waited)) writeFileSync(waited, "")
  await sleep(10)
}
`,
  )
  const first = f.start("pause-bridge")
  await eventually(() => f.events().includes("check bridge"))
  const second = f.startWithClock(preload, "")
  // The second release still finds the lock held on its next poll, 61 minutes later.
  await eventually(() => existsSync(waited) || second.child.exitCode !== null)
  expect(existsSync(waited)).toBe(true)
  expect(f.live()).toBe(id(2))
  const nextHistory = join(f.root, "next-history.json")
  writeFileSync(nextHistory, JSON.stringify([{ sha: newerSha, pr: 3 }, { sha, pr: 2 }, live]))
  renameSync(nextHistory, join(f.root, "history.json"))
  f.resume()
  expect(await first.result).toMatchObject({ code: 0 })
  expect(await second.result).toMatchObject({
    code: 0,
    out: expect.stringContaining(newerSha.slice(0, 8)),
  })
  expect(f.record()).toMatchObject({
    sha: newerSha,
    previous: id(3),
    published: [3],
    unpublished: [],
  })
}, 25_000)

test("restore recovers after a killed switch and blocks another release meanwhile", async () => {
  const f = await prepared()
  expect((await f.run("crash", sha)).code).toBe(137)
  expect(f.live()).toBe(id(2))
  expect((await f.run("", sha)).code).toBe(9)
  expect(f.live()).toBe(id(2))
  expect(await f.run("", "--hold", "--reason", "fixture", "--by", "test")).toMatchObject({
    code: 9,
  })
  expect(await f.run("", "--restore")).toMatchObject({ code: 10 })
  expect(f.live()).toBe(id(1))
  expect(f.events().filter((row) => row.startsWith("deploy "))).toEqual([
    `deploy ${id(2)}`,
    `deploy ${id(1)}`,
  ])
  expect(f.events()).toContain("check restored-edge")
  expect(f.events()).toContain("check restored-pages")
}, 25_000)

test("a lost reply to the next write keeps the new page files in service", async () => {
  const f = await prepared()
  expect(await f.run("next-write-unknown", sha)).toMatchObject({ code: 10 })
  expect(f.live()).toBe(id(2))
  expect(f.record()).toMatchObject({ servingVersion: id(2), result: "restored" })
  expect(written(f).slice(-3)).toEqual([2, 3, 2].map((n) => `deploy ${id(n)}`))
  expect(await f.run("", sha)).toMatchObject({ code: 0 })
  expect(f.record()).toMatchObject({ previous: id(2), servingVersion: id(6), result: "released" })
  for (const version of [id(2), id(5), id(6), id(7)]) {
    const chunks = join(f.store, "versions", version, "dist/client/_next/static/chunks")
    expect(readdirSync(chunks).sort()).toEqual(["aaaaaaaa.js", "oldchunk.js"])
  }
}, 25_000)

for (const scenario of [
  "promotion-missing",
  "promotion-false",
  "promotion-bad-flag",
  "promotion-expired",
  "promotion-bad-time",
  "promotion-no-time",
  "promotion-nan-time",
  "promotion-save-stalls",
  "promotion-child-stalls",
  "next-save-fails",
]) {
  test(`release: ${scenario} returns to previous before sending next`, async () => {
    const f = await prepared()
    const result = await f.run(scenario, sha)
    expect(result).toMatchObject({ code: 10 })
    if (scenario === "promotion-child-stalls")
      expect(f.events()).toContain("deployment child waited")
    expect(f.record()).toMatchObject({
      result: "restored",
      servingVersion: id(1),
      nextWriteStartedAt: null,
    })
    expect(written(f).filter((event) => event.startsWith("deploy "))).toEqual(
      [2, 1].map((n) => `deploy ${id(n)}`),
    )
  }, 20_000)
}

test("an unverified next from the latest restore blocks release and can be restored again", async () => {
  const f = await prepared()
  expect(await f.run("next-write-late", sha)).toMatchObject({ code: 10 })
  expect(f.live()).toBe(id(2))
  f.liveVersion(id(3))
  expect(await f.run("", sha)).toMatchObject({ code: 9 })
  expect(f.live()).toBe(id(3))
  expect(await f.run("", "--restore")).toMatchObject({ code: 10 })
  expect(f.live()).toBe(id(2))
  expect(f.record().steps["restored-pages-2"]).toMatchObject({ ok: true })
  expect(await f.run("", sha)).toMatchObject({ code: 0 })
  const writes = written(f)
  for (const different of [id(3), id(1), id(7), id(9)]) {
    f.liveVersion(different)
    expect(await f.run("")).toMatchObject({ code: 9 })
    expect(await f.run("", "--restore")).toMatchObject({ code: 11 })
    expect(written(f)).toEqual(writes)
  }
}, 45_000)

test("a repeated restore stays pending until its checks pass", async () => {
  for (const late of [true, false]) {
    const f = await prepared()
    expect((await f.run("next-write-late", sha)).code).toBe(10)
    if (late) f.liveVersion(id(3))
    const before = written(f)
    if (late) {
      expect((await f.run("recovery-save-fails", "--restore")).code).toBe(11)
      expect(written(f)).toEqual(before)
      expect(f.live()).toBe(id(3))
    }
    expect((await f.run("restore-static-failure", "--restore")).code).toBe(11)
    expect(f.live()).toBe(id(2))
    const failed = f.record().steps["restored-pages-2"]
    expect(failed).toMatchObject({ ok: false })
    const after = written(f)
    expect(after).toEqual(late ? [...before, `deploy ${id(2)}`] : before)
    expect((await f.run("", sha)).code).toBe(9)
    expect((await f.run("", "--dry-run")).code).toBe(9)
    f.liveVersion(id(4))
    expect((await f.run("", "--restore")).code).toBe(11)
    f.liveVersion(id(9))
    expect((await f.run("", "--restore")).code).toBe(11)
    expect(written(f)).toEqual(after)
    f.liveVersion(id(2))
    expect((await f.run("", "--restore")).code).toBe(10)
    expect(f.record().steps["restored-pages-2"]).toEqual(failed)
    expect(written(f)).toEqual(after)
    expect((await f.run("", sha)).code).toBe(0)
  }
}, 40_000)

test("interruption after reopening a restore cannot leave it completed", async () => {
  const f = await prepared()
  expect((await f.run("next-write-late", sha)).code).toBe(10)
  f.liveVersion(id(3))
  const restore = f.start("pause-restore", "--restore")
  await eventually(() => f.events().filter((row) => row === "check restored-pages").length === 2)
  restore.child.kill("SIGKILL")
  expect((await restore.result).code).toBe(137)
  f.resume()
  expect(f.live()).toBe(id(2))
  expect((await f.run("", sha)).code).toBe(9)
  expect((await f.run("", "--restore")).code).toBe(10)
}, 30_000)

async function interruptPreparation(f: Awaited<ReturnType<typeof prepared>>) {
  f.pauseUpload()
  const second = f.start("pause-local", sha)
  await eventually(
    () => f.events().filter((row) => row === "check local").length === 2 && f.uploadPaused(),
  )
  second.child.kill("SIGKILL")
  expect((await second.result).code).toBe(137)
  f.resume()
  return f.record()
}

async function finishLateUpload(f: Awaited<ReturnType<typeof prepared>>, rollout: string) {
  f.resumeUpload()
  await eventually(() => f.events().includes(`upload ${rollout}-bridge`))
}

function recoveryWrites(f: Awaited<ReturnType<typeof prepared>>) {
  const rows = f.events()
  return {
    deploys: rows.filter((row) => row.startsWith("deploy ")),
    uploads: rows.filter((row) => row.startsWith("upload ")),
  }
}

function expectRecoveryWrites(
  f: Awaited<ReturnType<typeof prepared>>,
  before: ReturnType<typeof recoveryWrites>,
  interrupted: string,
  ...deploys: string[]
) {
  const after = recoveryWrites(f)
  expect(after.deploys).toEqual([...before.deploys, ...deploys])
  expect(after.uploads).toEqual([...before.uploads, `upload ${interrupted}-bridge`])
}

test("closing a preparation with no traffic writes preserves the preceding release for recovery", async () => {
  const f = await prepared()
  expect((await f.run("next-write-late", sha)).code).toBe(10)
  const first = f.record()
  const waiting = await interruptPreparation(f)
  expect(waiting).toMatchObject({ result: "preparing" })
  const before = recoveryWrites(f)
  expect((await f.run("", "--restore")).code).toBe(10)
  await finishLateUpload(f, waiting.id)
  expect(f.record().result).toBe("not-started")
  expectRecoveryWrites(f, before, waiting.id)
  f.liveVersion(first.versions.next)
  expect((await f.run("", sha)).code).toBe(9)
  expect((await f.run("", "--restore")).code).toBe(10)
  expectRecoveryWrites(f, before, waiting.id, `deploy ${first.versions.bridge}`)
  expect(f.live()).toBe(first.versions.bridge)
}, 30_000)

test("legacy completed records keep their traffic ordering and incomplete evidence blocks release", async () => {
  for (const result of ["released", "restored"] as const) {
    const f = await prepared()
    expect((await f.run(result === "released" ? "" : "bridge-fails", sha)).code).toBe(
      result === "released" ? 0 : 10,
    )
    const record = f.record()
    expect(record.result).toBe(result)
    delete record.servingVersion
    delete record.nextWriteStartedAt
    const runs = join(f.store, "runs")
    const current = join(runs, record.id, "release.json")
    writeFileSync(current, JSON.stringify(record))
    for (const [i, state] of ["dry-run", "not-started"].entries()) {
      const newer = {
        ...record,
        id: `web-${sha.slice(0, 12)}-${crypto.randomUUID()}`,
        startedAt: new Date(Date.parse(record.startedAt) + (i + 1) * 1000).toISOString(),
        result: state,
        steps: {},
      }
      mkdirSync(join(runs, newer.id))
      writeFileSync(join(runs, newer.id, "release.json"), JSON.stringify(newer))
    }
    const writes = written(f)
    if (result === "released") expect((await f.run("", sha)).code).toBe(0)
    else expect((await f.run("", "--restore")).code).toBe(10)
    const updated = JSON.parse(readFileSync(current, "utf8"))
    delete updated.steps["switch-bridge"]
    writeFileSync(current, JSON.stringify(updated))
    expect((await f.run("", sha)).code).toBe(9)
    expect((await f.run("", "--restore")).code).toBe(11)
    expect(written(f)).toEqual(writes)
  }
}, 30_000)

test("a main-era rollback after serving next rechecks the confirmed previous version", async () => {
  const f = await prepared()
  expect((await f.run("bridge-fails", sha)).code).toBe(10)
  // Captured from the main release CLI (35b7bf5d) running pages-fail with the same fake CLI.
  const legacy = readFileSync(
    new URL("./fixtures/release-restored-legacy.json", import.meta.url),
    "utf8",
  )
  rmSync(join(f.store, "runs", f.record().id), { recursive: true })
  const { id: rollout } = JSON.parse(legacy)
  const dir = join(f.store, "runs", rollout)
  mkdirSync(dir)
  const path = join(dir, "release.json")
  writeFileSync(path, legacy)
  const initial = written(f)
  f.liveVersion(id(3))
  expect((await f.run("", "--restore")).code).toBe(11)
  expect(readFileSync(path, "utf8")).toBe(legacy)
  f.liveVersion(id(1))

  const archive = join(f.store, "versions", id(1), "archive.json")
  renameSync(archive, archive + ".missing")
  expect((await f.run("", "--restore")).code).toBe(11)
  expect(readFileSync(path, "utf8")).toBe(legacy)
  renameSync(archive + ".missing", archive)

  expect((await f.run("restore-static-failure", "--restore")).code).toBe(11)
  expect(f.record()).toMatchObject({
    result: "recovering",
    servingVersion: id(1),
    steps: { "restored-edge-2": { ok: true }, "restored-pages-2": { ok: false } },
  })
  expect((await f.run("", sha)).code).toBe(9)
  expect((await f.run("", "--restore")).code).toBe(10)
  expect((await f.run("", "--restore")).code).toBe(10)
  expect(f.record()).toMatchObject({ result: "restored", servingVersion: id(1) })
  expect(written(f)).toEqual(initial)
  expect(f.live()).toBe(id(1))
  expect((await f.run("", sha)).code).toBe(0)
}, 25_000)

for (const interrupt of [false, true]) {
  test(`restore hands an unswitched preparation back to a late next (${interrupt ? "interrupted" : "one invocation"})`, async () => {
    const f = await prepared()
    expect((await f.run("next-write-late", sha)).code).toBe(10)
    const first = f.record()
    const waiting = await interruptPreparation(f)
    expect(waiting).toMatchObject({ result: "preparing", previous: id(2) })
    const firstPath = join(f.store, "runs", first.id, "release.json")
    const waitingPath = join(f.store, "runs", waiting.id, "release.json")
    const initial = recoveryWrites(f)
    if (!interrupt) {
      writeFileSync(
        waitingPath,
        JSON.stringify({
          ...waiting,
          result: "switching",
          steps: { ...waiting.steps, "switch-bridge": { startedAt: waiting.startedAt } },
        }),
      )
      f.liveVersion(id(3))
      expect((await f.run("", "--restore")).code).toBe(11)
      await finishLateUpload(f, waiting.id)
      expect(f.live()).toBe(id(3))
      expectRecoveryWrites(f, initial, waiting.id)
      writeFileSync(waitingPath, JSON.stringify(waiting))
      for (const [recordPath, original, change, current] of [
        [waitingPath, waiting, { previous: id(1) }, id(3)],
        [firstPath, first, { nextWriteStartedAt: null }, id(3)],
        [waitingPath, waiting, { startedAt: first.startedAt }, id(3)],
        [waitingPath, waiting, {}, id(4)],
        [waitingPath, waiting, {}, id(9)],
      ] as const) {
        const modified = JSON.stringify({ ...original, ...change })
        writeFileSync(recordPath, modified)
        f.liveVersion(current)
        expect((await f.run("", "--restore")).code).toBe(11)
        expect(readFileSync(recordPath, "utf8")).toBe(modified)
        expectRecoveryWrites(f, initial, waiting.id)
        writeFileSync(recordPath, JSON.stringify(original))
      }
    }
    f.liveVersion(id(3))
    if (interrupt) {
      expect((await f.run("interrupt-recovery-handoff", "--restore")).code).toBe(137)
      await finishLateUpload(f, waiting.id)
      expect(f.record().result).toBe("not-started")
      expect(JSON.parse(readFileSync(firstPath, "utf8")).result).toBe("restored")
      expectRecoveryWrites(f, initial, waiting.id)
      expect(f.live()).toBe(id(3))
      expect((await f.run("", sha)).code).toBe(9)
    }
    expect((await f.run("", "--restore")).code).toBe(10)
    expect(f.record().result).toBe("not-started")
    expect(JSON.parse(readFileSync(firstPath, "utf8"))).toMatchObject({
      result: "restored",
      servingVersion: id(2),
    })
    expectRecoveryWrites(f, initial, waiting.id, `deploy ${id(2)}`)
    expect(f.live()).toBe(id(2))
    expect((await f.run("", sha)).code).toBe(0)
  }, 25_000)
}

test("repeating restore preserves the failed file and does not change traffic", async () => {
  const { f } = await undecided()
  expect(await f.run("restore-static-failure", "--restore")).toMatchObject({ code: 11 })
  const failed = f.record().steps["restored-pages"]
  expect(failed.checks.staticFailures[0]).toMatchObject({
    path: "/_next/static/chunks/abcdefgh.js",
    status: 404,
    observer: "browser",
    colo: "TST",
    version: "unknown",
  })
  const afterFailure = written(f)
  expect(await f.run("", "--restore")).toMatchObject({ code: 10 })
  expect(f.record().steps["restored-pages"]).toEqual(failed)
  expect(await f.run("", "--restore")).toMatchObject({ code: 10 })
  expect(written(f)).toEqual(afterFailure)
}, 40_000)

test("the traffic lock survives its parent while a deployment child can still write", async () => {
  const f = await prepared()
  const release = f.start("pause-deploy", sha)
  await eventually(() => f.events().includes(`deploy ${id(2)}`))
  release.child.kill("SIGKILL")
  expect(await release.result).toMatchObject({ code: 137 })
  const hold = f.start("", "--hold", "--reason", "検証", "--by", "試験")
  const restore = f.start("", "--restore")
  try {
    expect(await Promise.race([hold.result, restore.result, Bun.sleep(750)])).toBeUndefined()
    expect(f.live()).toBe(id(1))
  } finally {
    f.resume()
  }
  expect((await restore.result).code).toBe(10)
  expect([0, 9]).toContain((await hold.result).code)
  expect(f.live()).toBe(id(1))
  expect(written(f).slice(-2)).toEqual([`deploy ${id(2)}`, `deploy ${id(1)}`])
}, 25_000)

test("a stopped version blocks any writes", async () => {
  const f = await prepared()
  expect((await f.run("pages-fail", sha)).code).toBe(10)
  expect(f.live()).toBe(id(2))
  f.liveVersion(id(4))
  const before = written(f)
  expect(await f.run("")).toMatchObject({ code: 9, err: expect.stringContaining("急停止") })
  const archive = join(f.store, "versions", id(4), "archive.json")
  expect(JSON.parse(readFileSync(archive, "utf8")).stage).toBe("stop")
  f.history({ sha: newerSha }, { sha }, live)
  expect((await f.run("")).code).toBe(9)
  expect(written(f)).toEqual(before)
  expect(f.live()).toBe(id(4))
}, 25_000)

test("dry run verifies the local built artifacts with no remote writes", async () => {
  const f = await prepared()
  expect(await f.run("", "--dry-run", sha)).toMatchObject({ code: 0 })
  expect([...f.events()].sort()).toEqual([
    "check baseline",
    "check local",
    "check observers",
    "check restored-edge",
  ])
  expect(f.live()).toBe(id(1))
  expect(readdirSync(join(f.store, "runs"))).toHaveLength(1)
}, 25_000)

test("release dry run limits the environment at each queue submission", async () => {
  const f = await prepared()
  expect((await f.run("queue-env", "--dry-run", sha)).code).toBe(0)
  expect(f.events().sort()).toEqual([
    "check baseline",
    "check local",
    "check observers",
    "check restored-edge",
    "queue baseline",
    "queue build",
    "queue install",
    "queue local",
    ...Array<string>(4).fill("queue received runtime settings"),
  ])
  expect(f.live()).toBe(id(1))
}, 25_000)

async function eventually(condition: () => boolean) {
  const deadline = performance.now() + releaseWait
  while (performance.now() < deadline) {
    if (condition()) return
    await Bun.sleep(20)
  }
  expect(condition()).toBe(true)
}

/** Uploads and allocation changes. The source maps are sent alongside, in no fixed order. */
const written = (f: Awaited<ReturnType<typeof prepared>>) =>
  f.events().filter((row) => !row.startsWith("check ") && row !== "maps")

async function putHold(f: Awaited<ReturnType<typeof prepared>>) {
  const result = await f.run("", "--hold", "--reason", "検証", "--by", "試験")
  expect(result.code).toBe(0)
  return result.out.split(" ")[0]
}

test("no SHA means the latest head, and simultaneous invocations publish it once", async () => {
  const f = await prepared()
  const first = f.start("pause-bridge")
  await eventually(() => f.events().includes("check bridge"))
  const second = f.start("")
  expect(await Promise.race([second.result, Bun.sleep(300)])).toBeUndefined()
  f.resume()
  expect(await first.result).toMatchObject({ code: 0 })
  expect(await second.result).toMatchObject({ code: 0, out: expect.stringContaining("公開済み") })
  expect(f.live()).toBe(id(3))
  expect(written(f).filter((row) => row.startsWith("deploy "))).toEqual([
    `deploy ${id(2)}`,
    `deploy ${id(3)}`,
  ])
  const before = written(f)
  expect(await f.run("", sha)).toMatchObject({ code: 0 })
  expect(written(f)).toEqual(before)
}, 25_000)

test("binding changes require approval by name before any writes", async () => {
  const f = await prepared()
  const rejected = await f.run("binding-change", sha)
  expect(rejected.code).toBe(9)
  expect(rejected.err).toContain("bindings:QUOTE_LIMIT")
  expect(rejected.err).toContain("vars:RELEASE_FLAG")
  expect(rejected.err).not.toContain("fixture-private-value")
  expect(written(f)).toEqual([])
  expect(f.live()).toBe(id(1))
  expect(
    await f.run(
      "binding-change",
      sha,
      "--approve",
      "bindings:QUOTE_LIMIT",
      "--approve",
      "vars:RELEASE_FLAG",
    ),
  ).toMatchObject({ code: 0 })
  expect(f.live()).toBe(id(3))
}, 25_000)

test.each([
  ["live-buyers", "vars", "QUOTE_BUYERS"],
  ["bucket-missing", "R2バケット", "失敗 1件"],
])(
  "%s stops releases and dry runs before any writes",
  async (scenario, label, name) => {
    const f = await prepared()
    for (const args of [[], ["--dry-run"]]) {
      const { code, err } = await f.run(scenario, sha, ...args)
      expect(code).toBe(9)
      expect(err).toContain(label)
      expect(err).toContain(name)
      expect(err).not.toContain("fixture-private-buyer")
      expect(err).not.toContain("fixture-maps")
      expect(err).not.toContain("fixture-proofs")
    }
    expect(f.events()).toEqual(["check observers", "check observers"])
    expect(f.live()).toBe(id(1))
  },
  25_000,
)

test("the release stops if the currently deployed archive was changed", async () => {
  const f = await prepared()
  writeFileSync(join(f.store, "versions", id(1), "dist", "server", "index.js"), "tampered")
  expect(await f.run("", sha)).toMatchObject({ code: 9, err: expect.stringContaining("SHA-256") })
  expect(written(f)).toEqual([])
  expect(f.live()).toBe(id(1))
}, 25_000)

test("a source map upload that outlives a killed release holds no lock", async () => {
  const f = await prepared()
  const release = f.start("maps-orphan", sha)
  await eventually(() => {
    if (!f.mapsPid()) return false
    const rollout = f.record().id
    const events = f.events()
    return ["bridge", "next", "stop"].every((stage) =>
      events.includes(`upload ${rollout}-${stage}`),
    )
  })
  release.child.kill("SIGKILL")
  try {
    expect((await release.result).code).toBe(137)
    expect(await f.run("", sha)).toMatchObject({ code: 0 })
    expect(process.kill(f.mapsPid(), 0)).toBe(true)
  } finally {
    f.resume()
    process.kill(f.mapsPid(), "SIGKILL")
  }
}, 25_000)

async function undecided() {
  const f = await prepared()
  const result = await f.run("known-failure", sha)
  const { id: run, result: state } = f.record()
  expect(result.code).toBe(14)
  expect(result.err).toContain("2回のうち2回失敗")
  expect(result.err).toContain("old 2件(前の版2件)")
  expect(result.err).toContain(`--accept ${run}`)
  expect(state).toBe("undecided")
  f.history({ sha: newerSha, pr: 3 }, { sha, pr: 2 }, live)
  const before = f.events()
  expect(await f.run("")).toMatchObject({ code: 9, err: expect.stringContaining("判断待ち") })
  expect(f.events()).toEqual(before)
  return { f, run }
}

test("an undecided release blocks the next one until someone accepts it", async () => {
  const { f, run } = await undecided()
  const sign = ["--by", "試験", "--reason", "前からある"]
  expect(await f.run("", "--accept", run)).toMatchObject({ code: 9 })
  expect(await f.run("", "--accept", `${run}0`, ...sign)).toMatchObject({ code: 9 })
  expect(f.record().result).toBe("undecided")
  expect(await f.run("", "--accept", run, ...sign)).toMatchObject({ code: 0 })
  expect(f.record()).toMatchObject({
    result: "released",
    accepted: { by: "試験", reason: "前からある" },
  })
  expect(f.live()).toBe(id(3))
  expect(await f.run("")).toMatchObject({ code: 0 })
  expect(f.record()).toMatchObject({ sha: newerSha, published: [3] })
}, 40_000)

test("an undecided release can be restored, and the next one proceeds", async () => {
  const { f } = await undecided()
  // The previous version still shows the failure that it already had.
  expect(await f.run("known-failure", "--restore")).toMatchObject({ code: 10 })
  expect(f.live()).toBe(id(2))
  expect(await f.run("")).toMatchObject({ code: 0 })
  expect(f.record().sha).toBe(newerSha)
}, 40_000)

test("SIGHUP cancels local verification before switching", async () => {
  const f = await prepared()
  const release = f.start("pause-local", "--dry-run", sha)
  await eventually(() => f.events().includes("check local"))
  release.child.kill("SIGHUP")
  try {
    expect(await Promise.race([release.result, Bun.sleep(3_000)])).toMatchObject({
      code: 9,
      err: expect.stringContaining("シグナル"),
    })
    expect(written(f)).toEqual([])
    expect(f.live()).toBe(id(1))
  } finally {
    f.resume()
  }
}, 25_000)

test("an explicit commit that is not the newest passing one stops before writing", async () => {
  const f = await prepared()
  f.history({ sha: newerSha }, { sha }, live)
  expect(await f.run("", sha)).toMatchObject({ code: 12 })
  expect(written(f)).toEqual([])
  expect(f.live()).toBe(id(1))
}, 25_000)

test("all holds must be removed before publishing the newest passing commit", async () => {
  const f = await prepared()
  const first = await putHold(f)
  const second = await putHold(f)
  const release = f.start("", sha)
  const waiting = join(f.store, "waiting.json")
  await eventually(() => {
    try {
      return !!readFileSync(waiting)
    } catch {
      return false
    }
  })
  expect(written(f)).toEqual([])
  expect(await f.run("")).toMatchObject({ code: 13 })
  expect((await f.run("", "--unhold", first)).code).toBe(0)
  f.history({ sha: newerSha }, { sha }, live)
  expect(await Promise.race([release.result, Bun.sleep(500)])).toBeUndefined()
  expect(written(f)).toEqual([])
  expect((await f.run("", "--unhold", second)).code).toBe(0)
  expect(await release.result).toMatchObject({ code: 0 })
  expect(
    written(f)
      .filter((row) => row.startsWith("upload "))
      .every((row) => row.includes("b".repeat(12))),
  ).toBe(true)
  expect(f.live()).toBe(id(3))
}, 25_000)

test("a dry run ignores holds and never stands in for a waiting release", async () => {
  const f = await prepared()
  const hold = await putHold(f)
  const dry = f.start("pause-local", "--dry-run")
  await eventually(() => f.events().includes("check local"))
  const release = f.start("")
  expect(await Promise.race([release.result, Bun.sleep(750)])).toBeUndefined()
  f.resume()
  expect(await dry.result).toMatchObject({ code: 0 })
  expect((await f.run("", "--unhold", hold)).code).toBe(0)
  expect(await release.result).toMatchObject({ code: 0 })
  expect(f.live()).toBe(id(3))
}, 25_000)

test("a hold added while verifying locally prevents any allocation change", async () => {
  const f = await prepared()
  const release = f.start("pause-local", sha)
  await eventually(() => f.events().includes("check local"))
  const hold = await putHold(f)
  const before = written(f)
  f.resume()
  expect(await Promise.race([release.result, Bun.sleep(550)])).toBeUndefined()
  expect(written(f)).toEqual(before)
  expect(f.live()).toBe(id(1))
  expect((await f.run("", "--unhold", hold)).code).toBe(0)
  expect(await release.result).toMatchObject({ code: 0 })
  expect(f.live()).toBe(id(3))
}, 25_000)

test("an invocation already waiting for the release lock can delegate when a hold appears", async () => {
  const f = await prepared()
  const first = f.start("pause-local")
  await eventually(() => f.events().includes("check local"))
  const second = f.start("")
  expect(await Promise.race([second.result, Bun.sleep(350)])).toBeUndefined()
  const hold = await putHold(f)
  f.resume()
  try {
    expect(await Promise.race([second.result, Bun.sleep(3_000)])).toMatchObject({ code: 13 })
    expect(f.live()).toBe(id(1))
  } finally {
    await f.run("", "--unhold", hold)
  }
  expect(await first.result).toMatchObject({ code: 0 })
  expect(f.live()).toBe(id(3))
}, 25_000)

test("a hold cannot succeed during switching or production checks", async () => {
  const f = await prepared()
  const release = f.start("pause-bridge", sha)
  await eventually(() => f.events().includes("check bridge"))
  const hold = f.start("", "--hold", "--reason", "検証", "--by", "試験")
  expect(await Promise.race([hold.result, Bun.sleep(400)])).toBeUndefined()
  expect(f.live()).toBe(id(2))
  f.resume()
  expect(await hold.result).toMatchObject({ code: 0 })
  expect(f.live()).toBe(id(3))
  expect(f.events()).toContain("check production")
  expect(await release.result).toMatchObject({ code: 0 })
}, 25_000)

test("restore is allowed with a persisted hold", async () => {
  const f = await prepared()
  expect((await f.run("crash", sha)).code).toBe(137)
  const id = "00000000-0000-4000-8000-000000000000"
  writeFileSync(
    join(f.store, "holds.json"),
    JSON.stringify({
      revision: id,
      entries: [{ id, reason: "検証", by: "試験", createdAt: new Date().toISOString() }],
    }),
  )
  expect(await f.run("", "--restore")).toMatchObject({ code: 10 })
  expect(f.live()).toBe("00000000-0000-4000-8000-000000000001")
  expect(written(f).slice(-1)).toEqual(["deploy 00000000-0000-4000-8000-000000000001"])
}, 25_000)

test("unhold reports a release left waiting after the process was killed", async () => {
  const f = await prepared()
  const hold = await putHold(f)
  const release = f.start("", sha)
  await eventually(() => {
    try {
      return !!readFileSync(join(f.store, "waiting.json"))
    } catch {
      return false
    }
  })
  release.child.kill("SIGKILL")
  expect(await release.result).toMatchObject({ code: 137 })
  expect(await f.run("", "--unhold", hold)).toMatchObject({
    code: 0,
    out: expect.stringContaining("bun run release"),
  })
  expect(written(f)).toEqual([])
}, 25_000)

test("a killed preparation can resume automatically if the original version is still live", async () => {
  const f = await prepared()
  const first = f.start("pause-local", "--dry-run", sha)
  await eventually(() => f.events().includes("check local"))
  first.child.kill("SIGKILL")
  expect(await first.result).toMatchObject({ code: 137 })
  f.resume()
  expect(written(f)).toEqual([])
  expect(await f.run("", sha)).toMatchObject({ code: 0 })
  expect(f.live()).toBe(id(3))
}, 25_000)
