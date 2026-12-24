#!/usr/bin/env -S bun --no-env-file
// verify-luster-web helper: start one local preview of the built Worker, check it, drive it, stop it.
// Usage: bun --no-env-file .agents/skills/verify-luster-web/scripts/verify.ts <command> [options]
import { spawn, spawnSync } from "node:child_process"
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"

const root = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).stdout.trim()
const scratch = join(root, ".local/verify-luster-web")
const statePath = join(scratch, "run.json")
// Build and preview inputs. Handle local environment files outside git's content checks.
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
  "wrangler.pr-preview.jsonc",
  "migrations",
  ":(exclude,glob).env*",
  ":(exclude,glob).dev.vars*",
]
type Mode = "production" | "pr-preview"
type InputChange = { status: string; path: string }
type Stamp = ReturnType<typeof inputState> & { mode: Mode }
type Run = { runId: string; pid: number; port: number; url: string; evidence: string; mode: Mode }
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
      "--no-renames",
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
const envInputs = () =>
  readdirSync(root)
    .filter((path) => path.startsWith(".env") || path.startsWith(".dev.vars"))
    .sort()
const hasLocalEnv = (path: string) => path !== ".env.example"
const inputState = () => {
  const sha = head()
  const changed = changedInputs()
  const hash = new Bun.CryptoHasher("sha256").update(sha)
  for (const { status, path } of changed) {
    const file = join(root, path)
    hash.update(`\0${status}\0${path}\0`)
    const info = lstatSync(file, { throwIfNoEntry: false })
    if (info?.isSymbolicLink()) hash.update(readlinkSync(file))
    if (info?.isFile()) hash.update(readFileSync(file))
  }
  for (const path of envInputs()) {
    const info = lstatSync(join(root, path), { bigint: true, throwIfNoEntry: false })
    hash.update(
      `\0${path}\0${info?.ino}:${info?.mode}:${info?.size}:${info?.mtimeNs}:${info?.ctimeNs}`,
    )
    if (hasLocalEnv(path)) changed.push({ status: "local", path })
  }
  return { sha, changed, fingerprint: hash.digest("hex") }
}
const stampPath = join(root, "dist/.verify-luster-web-build.json")
const readStamp = (): Stamp | null =>
  existsSync(stampPath) ? JSON.parse(readFileSync(stampPath, "utf8")) : null
const provenance = (stamp: Stamp | null, now: ReturnType<typeof inputState>): Provenance =>
  !stamp?.mode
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
function fail(message: string): never {
  console.error("verify-luster-web: " + message)
  process.exit(1)
}
const requireNoLocalEnv = () => {
  if (envInputs().some(hasLocalEnv))
    fail(
      "use a clean worktree without local .env* or .dev.vars* files (the .env.example template is OK). Leave the existing files in place. Do not open, move or delete them.",
    )
}

// A pinned preview keeps one evidence folder per host, so repeated drive and look calls land together.
const remoteEvidence = (base: string) =>
  join(root, "shots/verify-luster-web", "preview-" + new URL(base).hostname.split(".")[0])

async function probe(url: string, mode: Mode) {
  const get = (path: string) =>
    fetch(url + path, { signal: AbortSignal.timeout(3_000) }).catch(() => null)
  const [page, api, catalog] = await Promise.all([
    get("/?lang=en"),
    get("/api/v3/inventory?limit=1"),
    mode === "pr-preview" ? get("/purchase-review") : null,
  ])
  const html = page?.ok ? await page.text() : ""
  const body = api?.ok
    ? ((await api.json().catch(() => null)) as { edition?: string; items?: unknown[] } | null)
    : null
  return {
    page: page?.status ?? 0,
    title: /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? null,
    inventory: api?.status ?? 0,
    edition: body?.edition ?? null,
    purchaseReview: catalog?.status ?? null,
    inventoryReady:
      mode === "pr-preview"
        ? catalog?.ok === true && Array.isArray(body?.items)
        : body?.edition === "V3",
  }
}

async function up() {
  requireNoLocalEnv()
  const existing = readRun()
  if (existing && alive(existing.pid))
    fail(`a run is already up at ${existing.url} (pid ${existing.pid}); run down first`)
  const port = Number(flag("--port") ?? 5180)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) fail("pass a port from 1024 to 65535")
  if (listener(port).length)
    fail(`port ${port} is taken by a process this helper did not start; pass --port`)
  const mode = flag("--mode") ?? "production"
  if (mode !== "production" && mode !== "pr-preview") fail("use --mode production or pr-preview")
  if (rest.includes("--no-build")) {
    const stamp = readStamp()
    const build = provenance(stamp, inputState())
    if (stamp?.mode !== mode || build === "stale" || build === "unstamped")
      fail("the build stamp does not match; run up without --no-build")
  } else {
    // Read the inputs before building, so an edit made while Vite runs shows up as stale.
    const before = inputState()
    const build = spawnSync("bun", ["--no-env-file", "run", "build", "--mode", mode], {
      cwd: root,
      stdio: "inherit",
    })
    if (build.status !== 0) fail("bun run build failed")
    writeFileSync(stampPath, JSON.stringify({ ...before, mode }))
  }
  const stamp = readStamp()
  const runId = new Date().toISOString().replace(/[:.]/g, "-")
  const evidence = join(root, "shots/verify-luster-web", runId)
  mkdirSync(evidence, { recursive: true })
  mkdirSync(scratch, { recursive: true })
  const log = openSync(join(evidence, "preview.log"), "w")
  const child = spawn(
    "bun",
    [
      "--no-env-file",
      "run",
      "start",
      "--mode",
      mode,
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--strictPort",
    ],
    {
      cwd: root,
      detached: true,
      stdio: ["ignore", log, log],
    },
  )
  closeSync(log)
  const url = `http://127.0.0.1:${port}`
  const run: Run = { runId, pid: child.pid!, port, url, evidence, mode }
  writeFileSync(statePath, JSON.stringify(run, null, 2))
  const expires = Date.now() + 60_000
  while (Date.now() < expires && alive(run.pid)) {
    const owners = listener(port)
    if (owners.length > 0 && owners.every((pid) => group(pid) === run.pid)) {
      const p = await probe(url, mode)
      if (p.page === 200 && p.inventoryReady) {
        const build = {
          provenance: provenance(stamp, inputState()),
          sha: stamp?.sha ?? null,
          changed: stamp?.changed ?? [],
        }
        console.log(JSON.stringify({ ready: true, ...run, build, ...p }, null, 2))
        child.unref()
        return
      }
    }
    await Bun.sleep(1000)
  }
  await down()
  fail("preview did not become ready; see preview.log in the evidence directory")
}

async function doctor() {
  const run = readRun() ?? fail("no run is up; run up first")
  const owners = listener(run.port)
  const stamp = readStamp()
  const now = inputState()
  const build = provenance(stamp, now)
  const portOwnedByRun = owners.length > 0 && owners.every((pid) => group(pid) === run.pid)
  const checks = {
    processAlive: alive(run.pid),
    portOwnedByRun,
    builtFromHead: build === "clean-head",
    build,
    mode: run.mode,
    builtSha: stamp?.sha ?? null,
    head: now.sha,
    builtWithChanges: stamp?.changed ?? [],
    changedSinceBuild: build === "stale" ? now.changed : [],
    ...(portOwnedByRun ? await probe(run.url, run.mode) : null),
  }
  const ok =
    checks.processAlive &&
    checks.portOwnedByRun &&
    (build === "clean-head" || build === "modified-inputs") &&
    checks.page === 200 &&
    checks.inventoryReady
  console.log(JSON.stringify({ ok, url: run.url, evidence: run.evidence, checks }, null, 2))
  if (!ok) process.exit(1)
}

function drive() {
  requireNoLocalEnv()
  const run = readRun() ?? fail("no run is up; run up first")
  if (flag("--base")) fail("drive uses the local run; use look for an existing preview URL")
  const spec = rest[0] ?? fail("drive needs a spec, e.g. routes.spec.ts")
  if (!/^[\w.-]+\.spec\.ts$/.test(spec) || spec.endsWith(".devnet.spec.ts"))
    fail("drive requires a local spec filename and does not run Devnet purchase tests")
  if (!flag("-g")) fail("pass -g with the reviewed test title")
  const label = (flag("--label") ?? spec).replace(/[^\w.-]+/g, "-")
  if (!label || label === "." || label === "..") fail("pass a filename for --label")
  const out = join(run.evidence, "drive", label)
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
    "--no-env-file",
    "x",
    "--no-install",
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
  const result = spawnSync("bun", args, {
    cwd: root,
    stdio: "inherit",
    env: {
      ...process.env,
      BASE_URL: run.url,
      DEMO_PREVIEW_URL: "",
      PR_PREVIEW_URL: run.mode === "pr-preview" ? run.url : "",
      PLAYWRIGHT_JSON_OUTPUT_NAME: join(out, "report.json"),
    },
  })
  console.log(`evidence: ${out}`)
  process.exit(result.status ?? 1)
}

type ConsoleEntry = { type: string; text: string; sourceUrl: string }
// Privy's own frames log these in WebKit. The sign-in form still works, so `look` counts them apart.
const privyFrameErrors = [
  {
    text: "Permission policy 'Fullscreen' check failed for document with origin 'https://auth.privy.io'.",
    source: /^https:\/\/auth\.privy\.io\/cdn-cgi\/challenge-platform\/.*\/main\.js(?:\?|$)/,
  },
  {
    text: "Refused to apply a stylesheet because its hash, its nonce, or 'unsafe-inline' does not appear in the style-src directive of the Content Security Policy.",
    source: /^(?:about:blank$|https:\/\/auth\.privy\.io\/apps\/[^/]+\/embedded-wallets(?:\?|$))/,
  },
]
const fromPrivyFrame = ({ text, sourceUrl }: ConsoleEntry) =>
  privyFrameErrors.some((known) => known.text === text && known.source.test(sourceUrl))

async function look() {
  const { chromium, devices, webkit } = await import("@playwright/test")
  const run = readRun()
  const base = flag("--base") ?? run?.url ?? fail("no run is up and no --base given")
  const evidence = flag("--base") ? remoteEvidence(base) : run!.evidence
  const path = rest[0] ?? "/"
  const target = new URL(path, base)
  const origin = new URL(base).origin
  if (target.origin !== origin) fail("look takes a path on the selected server")
  const width = Number(flag("--width") ?? 1440)
  const signIn = rest.includes("--sign-in")
  if (signIn && (flag("--base") || run?.mode !== "production" || target.pathname !== "/"))
    fail("--sign-in requires the local Gacha page in production mode")
  const phone = width < 600
  const browser = await (phone ? webkit : chromium).launch()
  const context = await browser.newContext(
    phone
      ? { ...devices["iPhone 14"], viewport: { width, height: 844 } }
      : { viewport: { width, height: 900 } },
  )
  const page = await context.newPage()
  const consoleMessages: ConsoleEntry[] = []
  const pageErrors: string[] = []
  const badResponses: string[] = []
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning")
      consoleMessages.push({ type: m.type(), text: m.text(), sourceUrl: m.location().url })
  })
  page.on("pageerror", (e) => pageErrors.push(e.message))
  page.on("response", (r) => {
    if (r.status() >= 400 && new URL(r.url()).origin === origin)
      badResponses.push(`${r.status()} ${r.url()}`)
  })
  await page.goto(target.href, { waitUntil: "networkidle" })
  await page
    .locator("main .sk")
    .first()
    .waitFor({ state: "detached", timeout: 15_000 })
    .catch(() => {})
  let emailAcceptsTyping: boolean | null = null
  if (signIn) {
    emailAcceptsTyping = await (async () => {
      await page.locator("#m-action").getByRole("button", { name: "Draw now" }).click()
      const email = page.locator("#privy-modal-content input[type=email]")
      const sample = "visitor@example.invalid"
      await email.waitFor({ state: "visible", timeout: 10_000 })
      await email.pressSequentially(sample, { timeout: 10_000 })
      return (await email.inputValue()) === sample
    })().catch(() => false)
  }
  const dialog = flag("--dialog")
  const dialogOpened = dialog
    ? await page
        .getByRole("dialog", { name: dialog, exact: true })
        .waitFor({ state: "visible", timeout: 10_000 })
        .then(() => true)
        .catch(() => false)
    : null
  const slug = [
    target.pathname.replace(/[^\w]+/g, "-").replace(/^-|-$/g, "") || "top",
    target.search.replace(/[^\w]+/g, "-").replace(/^-|-$/g, ""),
    width,
    signIn && "sign-in",
  ]
    .filter(Boolean)
    .join("-")
  mkdirSync(join(evidence, "look"), { recursive: true })
  await page.screenshot({
    path: join(evidence, "look", slug + ".png"),
    fullPage: false,
    // Show an opening dialog at its final position.
    animations: dialog ? "disabled" : "allow",
  })
  const errors = consoleMessages.filter((entry) => entry.type === "error")
  const known = phone && emailAcceptsTyping ? errors.filter(fromPrivyFrame) : []
  const report = {
    requested: target.href,
    finalUrl: page.url(),
    sameOrigin: new URL(page.url()).origin === origin,
    engine: phone ? "webkit" : "chromium",
    viewport: page.viewportSize(),
    title: await page.title(),
    h1: await page
      .locator("h1")
      .first()
      .innerText({ timeout: 1_000 })
      .catch(() => null),
    body: (
      await page
        .locator("main")
        .innerText({ timeout: 1_000 })
        .catch(() => "")
    ).slice(0, 400),
    emailAcceptsTyping,
    dialogOpened,
    knownPrivyErrors: known.length,
    unexpectedConsoleErrors: errors.filter((entry) => !known.includes(entry)),
    consoleMessages,
    pageErrors,
    badResponses,
  }
  writeFileSync(join(evidence, "look", slug + ".json"), JSON.stringify(report, null, 2))
  await browser.close()
  console.log(
    JSON.stringify({ evidence: join(evidence, "look", slug + ".png"), ...report }, null, 2),
  )
  if (emailAcceptsTyping === false || dialogOpened === false) process.exitCode = 1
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
    "usage: verify.ts up [--mode production|pr-preview] [--port 5180] [--no-build] | doctor | drive <spec> -g title [--project p] [--label l] | look <path> [--width 1440|390] [--dialog name] [--base url | --sign-in] | down",
  )
  process.exit(command === "help" ? 0 : 1)
}
await commands[command]()
