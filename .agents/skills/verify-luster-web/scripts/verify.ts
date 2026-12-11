#!/usr/bin/env bun
// verify-luster-web helper: start one local preview of the built Worker, check it, drive it, stop it.
// Usage: bun .agents/skills/verify-luster-web/scripts/verify.ts <up|doctor|drive|look|down> [options]
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { chromium, devices, webkit } from "@playwright/test"

const root = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).stdout.trim()
const scratch = join(root, ".local/verify-luster-web")
const statePath = join(scratch, "run.json")
// Everything `bun run build` reads from the checkout: sources, served assets, the scripts vite.config.ts
// imports, root build configuration and the env files Vite and the Cloudflare plugin load.
const buildInputs = [
  "src",
  "worker",
  "public",
  "scripts",
  "package.json",
  "bun.lock",
  "vite.config.ts",
  "next.config.ts",
  "next-env.d.ts",
  "tsconfig.json",
  "wrangler.jsonc",
  ":(glob).env*",
  ":(glob).dev.vars*",
]
// A build input that differs from HEAD, as git reports it: modified, staged, untracked (??) or ignored (!!).
type InputChange = { status: string; path: string }
// What `up` records about each build it makes. `fingerprint` covers HEAD and the contents of every changed input.
type Stamp = { sha: string; changed: InputChange[]; fingerprint: string }
type Run = { runId: string; pid: number; port: number; url: string; evidence: string }
// clean-head: built from HEAD with no changed input. modified-inputs: built from HEAD plus the listed changes.
// stale: HEAD or an input changed after the build. unstamped: dist/ was not built by `up`.
type Provenance = "clean-head" | "modified-inputs" | "stale" | "unstamped"

const [command = "help", ...rest] = process.argv.slice(2)
const flag = (name: string) => {
  const i = rest.indexOf(name)
  return i >= 0 ? rest[i + 1] : undefined
}
const git = (...args: string[]) =>
  spawnSync("git", args, { cwd: root, encoding: "utf8" }).stdout.trim()
const head = () => git("rev-parse", "HEAD")
const changedInputs = (): InputChange[] =>
  spawnSync(
    "git",
    [
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all",
      "--ignored=matching",
      "--",
      ...buildInputs,
    ],
    { cwd: root, encoding: "utf8" },
  )
    .stdout.split("\0")
    .filter((entry) => entry.length > 3)
    .map((entry) => ({ status: entry.slice(0, 2), path: entry.slice(3) }))
    .filter((change) => !change.path.startsWith("dist/"))
const inputState = () => {
  const sha = head()
  const changed = changedInputs()
  const hash = new Bun.CryptoHasher("sha256").update(sha)
  for (const { status, path } of changed) {
    const file = join(root, path)
    hash.update(`\0${status}\0${path}\0`)
    if (existsSync(file) && !path.endsWith("/")) hash.update(readFileSync(file))
  }
  return { sha, changed, fingerprint: hash.digest("hex") }
}
const stampPath = join(root, "dist/.verify-luster-web-build.json")
const readStamp = (): Stamp | null =>
  existsSync(stampPath) ? JSON.parse(readFileSync(stampPath, "utf8")) : null
const provenance = (stamp: Stamp | null, now: Stamp): Provenance =>
  !stamp
    ? "unstamped"
    : stamp.fingerprint !== now.fingerprint
      ? "stale"
      : stamp.changed.length
        ? "modified-inputs"
        : "clean-head"
const readRun = (): Run | null =>
  existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : null
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const listener = (port: number) =>
  spawnSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], { encoding: "utf8" })
    .stdout.split("\n")
    .filter(Boolean)
    .map(Number)
const group = (pid: number) =>
  Number(spawnSync("ps", ["-o", "pgid=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim())
const fail = (message: string): never => {
  console.error("verify-luster-web: " + message)
  process.exit(1)
}

// A pinned preview keeps one evidence folder per host, so repeated drive and look calls land together.
const remoteEvidence = (base: string) =>
  join(root, "shots/verify-luster-web", "preview-" + new URL(base).hostname.split(".")[0])

async function probe(url: string) {
  const page = await fetch(url + "/?lang=en").catch(() => null)
  const html = page?.ok ? await page.text() : ""
  const api = await fetch(url + "/api/v3/inventory?limit=1").catch(() => null)
  const body = api?.ok ? ((await api.json()) as { edition?: string }) : null
  return {
    page: page?.status ?? 0,
    title: /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? null,
    inventory: api?.status ?? 0,
    edition: body?.edition ?? null,
  }
}

async function up() {
  const existing = readRun()
  if (existing && alive(existing.pid))
    fail(`a run is already up at ${existing.url} (pid ${existing.pid}); run down first`)
  const port = Number(flag("--port") ?? 5180)
  if (listener(port).length)
    fail(`port ${port} is taken by a process this helper did not start; pass --port`)
  if (!rest.includes("--no-build")) {
    // Read the inputs before building, so an edit made while Vite runs shows up as stale.
    const before = inputState()
    const build = spawnSync("bun", ["run", "build"], { cwd: root, stdio: "inherit" })
    if (build.status !== 0) fail("bun run build failed")
    writeFileSync(stampPath, JSON.stringify(before))
  }
  const stamp = readStamp()
  const runId = new Date().toISOString().replace(/[:.]/g, "-")
  const evidence = join(root, "shots/verify-luster-web", runId)
  mkdirSync(evidence, { recursive: true })
  mkdirSync(scratch, { recursive: true })
  const log = Bun.file(join(scratch, "preview.log")).writer()
  const child = spawn(
    "bun",
    ["run", "start", "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
    {
      cwd: root,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    },
  )
  child.stdout.on("data", (d) => log.write(d))
  child.stderr.on("data", (d) => log.write(d))
  const url = `http://127.0.0.1:${port}`
  const run: Run = { runId, pid: child.pid!, port, url, evidence }
  writeFileSync(statePath, JSON.stringify(run, null, 2))
  for (let i = 0; i < 60; i++) {
    const p = await probe(url)
    if (p.page === 200 && p.edition === "V3") {
      child.unref()
      child.stdout.destroy()
      child.stderr.destroy()
      const build = {
        provenance: provenance(stamp, inputState()),
        sha: stamp?.sha ?? null,
        changed: stamp?.changed ?? [],
      }
      console.log(JSON.stringify({ ready: true, ...run, build, ...p }, null, 2))
      process.exit(0)
    }
    await Bun.sleep(1000)
  }
  await down()
  fail("preview did not become ready in 60 s; see the log printed above")
}

async function doctor() {
  const run = readRun() ?? fail("no run is up; run up first")
  const owners = listener(run.port)
  const stamp = readStamp()
  const now = inputState()
  const build = provenance(stamp, now)
  const checks = {
    processAlive: alive(run.pid),
    portOwnedByRun: owners.length > 0 && owners.every((pid) => group(pid) === run.pid),
    // Only a build of HEAD with no changed input, and no change since, is this commit.
    builtFromHead: build === "clean-head",
    build,
    builtSha: stamp?.sha ?? null,
    head: now.sha,
    builtWithChanges: stamp?.changed ?? [],
    changedSinceBuild: build === "stale" ? now.changed : [],
    ...(await probe(run.url)),
  }
  const ok =
    checks.processAlive &&
    checks.portOwnedByRun &&
    checks.builtFromHead &&
    checks.page === 200 &&
    checks.edition === "V3"
  console.log(JSON.stringify({ ok, url: run.url, evidence: run.evidence, checks }, null, 2))
  if (!ok) process.exit(1)
}

function drive() {
  const run = readRun()
  const base = flag("--base") ?? run?.url ?? fail("no run is up and no --base given")
  const evidence = flag("--base") ? remoteEvidence(base) : run!.evidence
  const spec = rest[0] ?? fail("drive needs a spec, e.g. routes.spec.ts")
  const label = (flag("--label") ?? spec).replace(/[^\w.-]+/g, "-")
  const out = join(evidence, "drive", label)
  mkdirSync(out, { recursive: true })
  // The repo config keeps screenshots for failures only; this run-local overlay keeps the final frame of every test.
  mkdirSync(scratch, { recursive: true })
  const config = join(scratch, "playwright.config.ts")
  writeFileSync(
    config,
    `import base from ${JSON.stringify(join(root, "playwright.config.ts"))}
export default { ...base, testDir: ${JSON.stringify(join(root, "e2e"))}, use: { ...base.use, screenshot: "on" } }
`,
  )
  const args = [
    "playwright",
    "test",
    spec,
    "--config",
    config,
    "--trace",
    "on",
    "--output",
    join(out, "results"),
    "--reporter",
    "list,json",
  ]
  for (const name of ["-g", "--project"]) if (flag(name)) args.push(name, flag(name)!)
  const result = spawnSync("bunx", args, {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, BASE_URL: base, PLAYWRIGHT_JSON_OUTPUT_NAME: join(out, "report.json") },
  })
  console.log(`evidence: ${out}`)
  process.exit(result.status ?? 1)
}

async function look() {
  const run = readRun()
  const base = flag("--base") ?? run?.url ?? fail("no run is up and no --base given")
  const evidence = flag("--base") ? remoteEvidence(base) : run!.evidence
  const path = rest[0] ?? "/"
  const width = Number(flag("--width") ?? 1440)
  const phone = width < 600
  const browser = await (phone ? webkit : chromium).launch()
  const context = await browser.newContext(
    phone
      ? { ...devices["iPhone 14"], viewport: { width, height: 844 } }
      : { viewport: { width, height: 900 } },
  )
  const page = await context.newPage()
  const origin = new URL(base).origin
  const consoleLines: string[] = []
  const pageErrors: string[] = []
  const badResponses: string[] = []
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning")
      consoleLines.push(`${m.type()}: ${m.text()}`)
  })
  page.on("pageerror", (e) => pageErrors.push(e.message))
  page.on("response", (r) => {
    if (r.status() >= 400 && new URL(r.url()).origin === origin)
      badResponses.push(`${r.status()} ${r.url()}`)
  })
  await page.goto(new URL(path, base).href, { waitUntil: "networkidle" })
  await page
    .locator("main .sk")
    .first()
    .waitFor({ state: "detached", timeout: 15_000 })
    .catch(() => {})
  const target = new URL(path, base)
  const slug = [
    target.pathname.replace(/[^\w]+/g, "-").replace(/^-|-$/g, "") || "top",
    target.search.replace(/[^\w]+/g, "-").replace(/^-|-$/g, ""),
    width,
  ]
    .filter(Boolean)
    .join("-")
  mkdirSync(join(evidence, "look"), { recursive: true })
  await page.screenshot({ path: join(evidence, "look", slug + ".png"), fullPage: false })
  const report = {
    requested: new URL(path, base).href,
    finalUrl: page.url(),
    sameOrigin: new URL(page.url()).origin === origin,
    engine: phone ? "webkit" : "chromium",
    viewport: page.viewportSize(),
    title: await page.title(),
    h1: await page
      .locator("h1")
      .first()
      .innerText()
      .catch(() => null),
    body: (
      await page
        .locator("main")
        .innerText()
        .catch(() => "")
    ).slice(0, 400),
    consoleLines,
    pageErrors,
    badResponses,
  }
  writeFileSync(join(evidence, "look", slug + ".json"), JSON.stringify(report, null, 2))
  await browser.close()
  console.log(
    JSON.stringify({ evidence: join(evidence, "look", slug + ".png"), ...report }, null, 2),
  )
}

async function down() {
  const run = readRun()
  if (run && alive(run.pid)) {
    process.kill(-run.pid, "SIGTERM")
    for (let i = 0; i < 20 && (alive(run.pid) || listener(run.port).length); i++)
      await Bun.sleep(250)
    if (alive(run.pid)) process.kill(-run.pid, "SIGKILL")
  }
  rmSync(scratch, { recursive: true, force: true })
  const left = run ? listener(run.port) : []
  console.log(
    JSON.stringify(
      {
        stopped: !!run,
        portFree: left.length === 0,
        evidence: run?.evidence ?? null,
        evidenceKept: run ? existsSync(run.evidence) : null,
      },
      null,
      2,
    ),
  )
  if (left.length) process.exit(1)
}

const commands: Record<string, () => unknown> = { up, doctor, drive, look, down }
if (!commands[command]) {
  console.log(
    "usage: verify.ts up [--port 5180] [--no-build] | doctor | drive <spec> [-g title] [--project p] [--label l] [--base url] | look <path> [--width 1440|390] [--base url] | down",
  )
  process.exit(command === "help" ? 0 : 1)
}
await commands[command]()
