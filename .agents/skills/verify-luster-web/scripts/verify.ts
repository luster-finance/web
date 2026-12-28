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
import { basename, join } from "node:path"

const root = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).stdout.trim()
const scratch = join(root, ".local/verify-luster-web")
const statePath = join(scratch, "run.json")
const inputFolders = ["src", "worker", "public", "scripts", "migrations"]
// Build and preview inputs. Local environment files are handled apart, without reading them.
const isEnvFile = (path: string) => /^\.(?:env|dev\.vars)/.test(basename(path))
const buildInputs = [
  ...inputFolders,
  "package.json",
  "bun.lock",
  "vite.config.ts",
  "next.config.ts",
  "next-env.d.ts",
  "tsconfig.json",
  "wrangler.jsonc",
  "wrangler.pr-preview.jsonc",
]
type Mode = "production" | "pr-preview"
type InputChange = { status: string; path: string }
type Stamp = ReturnType<typeof inputState> & { mode: Mode }
type Member = { pid: number; started: string }
type Run = {
  runId: string
  // Leader of the process group, and the members seen by `up` with their start times.
  pid: number
  members: Member[]
  port: number
  url: string
  evidence: string
  mode: Mode
}
// clean-head: built from HEAD with no changed input. modified-inputs: built from HEAD plus the listed changes.
// stale: HEAD or an input changed after the build. unstamped: dist/ was not built by `up`.
type Provenance = "clean-head" | "modified-inputs" | "stale" | "unstamped"

// What each command takes. Anything else fails, so a misspelled option cannot drop a check.
type Usage = { argument?: string; values?: string[]; switches?: string[] }
const usages = {
  up: { values: ["--mode", "--port"], switches: ["--no-build"] },
  doctor: {},
  drive: { argument: "spec", values: ["-g", "--project", "--label"] },
  look: {
    argument: "path",
    values: ["--width", "--dialog", "--expect-status", "--base"],
    switches: ["--sign-in"],
  },
  down: {},
} satisfies Record<string, Usage>
type Command = keyof typeof usages
const [command = "help", ...rest] = process.argv.slice(2)
const options = new Map<string, string>()
let argument: string | undefined
function readArguments(name: Command) {
  const usage: Usage = usages[name]
  const allowed = [...(usage.values ?? []), ...(usage.switches ?? [])]
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i]!
    if (!word.startsWith("-")) {
      if (!usage.argument || argument !== undefined)
        fail(`${name} does not take "${word}"; quote a value that has spaces`)
      argument = word
      continue
    }
    if (!allowed.includes(word))
      fail(
        `${name} does not take ${word}; ${allowed.length ? `use ${allowed.join(", ")}, with a space before the value` : "it has no options"}`,
      )
    if (options.has(word)) fail(`${word} is given twice`)
    if (usage.switches?.includes(word)) {
      options.set(word, "")
      continue
    }
    const value = rest[++i]
    if (!value || value.startsWith("-")) fail(`${word} needs a value`)
    options.set(word, value)
  }
}
const flag = (name: string) => options.get(name)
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
    .filter(({ path }) => !isEnvFile(path))
const envInputs = () =>
  [
    ...readdirSync(root),
    ...inputFolders.flatMap((folder) =>
      readdirSync(join(root, folder), { recursive: true }).map((path) =>
        join(folder, String(path)),
      ),
    ),
  ]
    .filter(isEnvFile)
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
  for (const path of envInputs().filter(hasLocalEnv)) {
    const info = lstatSync(join(root, path), { bigint: true, throwIfNoEntry: false })
    hash.update(
      `\0${path}\0${info?.ino}:${info?.mode}:${info?.size}:${info?.mtimeNs}:${info?.ctimeNs}`,
    )
    changed.push({ status: "local", path })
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
  existsSync(statePath) ? { members: [], ...JSON.parse(readFileSync(statePath, "utf8")) } : null
const groupMembers = (pgid: number): Member[] =>
  spawnSync("ps", ["-axo", "pid=,pgid=,stat=,lstart="], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
  })
    .stdout.split("\n")
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line))
    .filter((m) => m && Number(m[2]) === pgid && !m[3]!.startsWith("Z"))
    .map((m) => ({ pid: Number(m![1]), started: m![4]! }))
// A pid can be reused. The group is this run's only while a process seen by `up` is still in it.
const ownMembers = (run: Run) => {
  const now = groupMembers(run.pid)
  return now.some((m) => run.members.some((r) => r.pid === m.pid && r.started === m.started))
    ? now
    : []
}
const listener = (port: number) =>
  spawnSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], { encoding: "utf8" })
    .stdout.split("\n")
    .filter(Boolean)
    .map(Number)
const portOwned = (run: Run) => {
  const owners = listener(run.port)
  const members = ownMembers(run)
  return owners.length > 0 && owners.every((pid) => members.some((m) => m.pid === pid))
}
function fail(message: string): never {
  console.error("verify-luster-web: " + message)
  process.exit(1)
}
const requireNoLocalEnv = () => {
  if (envInputs().some(hasLocalEnv))
    fail(
      "use a clean worktree without local .env* or .dev.vars* files (the root .env.example is OK). Leave the existing files in place. Do not open, move or delete them.",
    )
}

// A pinned preview keeps one evidence folder per host, so repeated drive and look calls land together.
const remoteEvidence = (base: string) =>
  join(root, "shots/verify-luster-web", "preview-" + new URL(base).hostname.split(".")[0])

async function probe(url: string, mode: Mode) {
  const get = (path: string) =>
    fetch(url + path, { signal: AbortSignal.timeout(10_000) }).catch(() => null)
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
        : body?.edition === "V3" && !!body.items?.length,
  }
}

async function up() {
  requireNoLocalEnv()
  const existing = readRun()
  if (existing && ownMembers(existing).length)
    fail(`a run is already up at ${existing.url} (pid ${existing.pid}); run down first`)
  const port = Number(flag("--port") ?? 5180)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) fail("pass a port from 1024 to 65535")
  if (listener(port).length)
    fail(`port ${port} is taken by a process this helper did not start; pass --port`)
  const mode = flag("--mode") ?? "production"
  if (mode !== "production" && mode !== "pr-preview") fail("use --mode production or pr-preview")
  if (options.has("--no-build")) {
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
  // The browser tests' server: fixed data, so the lists have coins and nothing reads Devnet.
  const child = spawn("node", ["e2e/serve.ts", "--port", String(port)], {
    cwd: root,
    detached: true,
    stdio: ["ignore", log, log],
  })
  closeSync(log)
  const url = `http://127.0.0.1:${port}`
  const run: Run = { runId, pid: child.pid!, members: [], port, url, evidence, mode }
  const expires = Date.now() + 60_000
  while (Date.now() < expires && child.exitCode === null && child.signalCode === null) {
    run.members = groupMembers(run.pid)
    writeFileSync(statePath, JSON.stringify(run, null, 2))
    if (portOwned(run)) {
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

async function inspect(run: Run) {
  const stamp = readStamp()
  const now = inputState()
  const build = provenance(stamp, now)
  const portOwnedByRun = portOwned(run)
  const checks = {
    processAlive: ownMembers(run).length > 0,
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
    stamp?.mode === run.mode &&
    (build === "clean-head" || build === "modified-inputs") &&
    checks.page === 200 &&
    checks.inventoryReady === true
  return { ok, url: run.url, evidence: run.evidence, checks }
}

async function doctor() {
  const result = await inspect(readRun() ?? fail("no run is up; run up first"))
  console.log(JSON.stringify(result, null, 2))
  if (!result.ok) process.exit(1)
}

// Evidence must come from this run's server and the current build.
async function requireHealthy(run: Run) {
  const { ok, checks } = await inspect(run)
  if (!ok) fail("doctor failed; run down, then up. " + JSON.stringify(checks))
  const { build, builtSha, builtWithChanges } = checks
  return { build, builtSha, builtWithChanges }
}

async function drive() {
  requireNoLocalEnv()
  const run = readRun() ?? fail("no run is up; run up first")
  const spec = argument ?? fail("drive needs a spec, e.g. routes.spec.ts")
  if (/devnet/i.test(spec)) fail("drive does not run Devnet purchase tests")
  if (!spec.endsWith(".spec.ts") || !readdirSync(join(root, "e2e")).includes(spec))
    fail("drive needs the exact name of a spec file in e2e/")
  if (!flag("-g")) fail("pass -g with the reviewed test title")
  const label = (flag("--label") ?? spec).replace(/[^\w.-]+/g, "-")
  if (!label || label === "." || label === "..") fail("pass a filename for --label")
  const build = await requireHealthy(run)
  const out = join(run.evidence, "drive", label)
  const reportPath = join(out, "report.json")
  rmSync(reportPath, { force: true })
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
    // Playwright reads this as a regular expression and would also run partial matches.
    `^${join(root, "e2e", spec).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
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
  // These two turn on the real Devnet purchase.
  delete process.env.DRAW_BUYER
  delete process.env.DRAW_SIGNER
  // Left over from the shell, these point tests at another server than this run's.
  for (const name of [
    "BRIDGE_URL",
    "DEMO_PREVIEW_URL",
    "DESIGN_REVIEW_URL",
    "FRAME_PREVIEW_URL",
    "NEXT_URL",
    "OLD_CLIENT_URL",
    "PR_PREVIEW_URL",
  ])
    delete process.env[name]
  const result = spawnSync("bun", args, {
    cwd: root,
    stdio: "inherit",
    env: {
      ...process.env,
      BASE_URL: run.url,
      ...(run.mode === "pr-preview" && { PR_PREVIEW_URL: run.url }),
      PLAYWRIGHT_JSON_OUTPUT_NAME: reportPath,
    },
  })
  console.log(`evidence: ${out}`)
  if (!existsSync(reportPath)) fail("Playwright wrote no report")
  const report = JSON.parse(readFileSync(reportPath, "utf8"))
  writeFileSync(
    reportPath,
    JSON.stringify({ verify: { url: run.url, ...build }, ...report }, null, 2),
  )
  if (result.status !== 0) process.exit(result.status ?? 1)
  const { expected, skipped } = report.stats
  if (!expected || skipped) fail(`${expected} passed and ${skipped} skipped; every test must run`)
}

type ConsoleEntry = { type: string; text: string; sourceUrl: string }
// Privy's own frames log these in WebKit once sign-in opens. The form still works, so `look` counts them apart.
const privyFullscreen =
  "Permission policy 'Fullscreen' check failed for document with origin 'https://auth.privy.io'."
const privyStyle =
  "Refused to apply a stylesheet because its hash, its nonce, or 'unsafe-inline' does not appear in the style-src directive of the Content Security Policy."
const fromPrivy = (errors: ConsoleEntry[]) => {
  const style = errors.filter(
    ({ text, sourceUrl }) =>
      text === privyStyle &&
      /^https:\/\/auth\.privy\.io\/apps\/[^/]+\/embedded-wallets(?:\?|$)/.test(sourceUrl),
  )
  return errors.filter(
    (entry) =>
      style.includes(entry) ||
      // The wallet frame's blank child repeats the same error without naming Privy.
      (style.length > 0 && entry.text === privyStyle && entry.sourceUrl === "about:blank") ||
      (entry.text === privyFullscreen &&
        /^https:\/\/auth\.privy\.io\/cdn-cgi\/challenge-platform\/.*\/main\.js(?:\?|$)/.test(
          entry.sourceUrl,
        )),
  )
}

async function look() {
  const { chromium, devices, webkit } = await import("@playwright/test")
  const run = readRun()
  const base = flag("--base") ?? run?.url ?? fail("no run is up and no --base given")
  const evidence = flag("--base") ? remoteEvidence(base) : run!.evidence
  const path = argument ?? "/"
  const target = new URL(path, base)
  const origin = new URL(base).origin
  if (target.origin !== origin) fail("look takes a path on the selected server")
  const width = Number(flag("--width") ?? 1440)
  if (!Number.isInteger(width) || width < 1) fail("pass a whole number of pixels for --width")
  const expectStatus = Number(flag("--expect-status") ?? 200)
  if (!Number.isInteger(expectStatus)) fail("pass an HTTP status for --expect-status")
  const signIn = options.has("--sign-in")
  if (signIn && (flag("--base") || run?.mode !== "production" || target.pathname !== "/"))
    fail("--sign-in requires the local Gacha page in production mode")
  const build = flag("--base")
    ? { build: "not checked: --base", builtSha: null }
    : await requireHealthy(run!)
  const phone = width < 600
  const browser = await (phone ? webkit : chromium).launch()
  const context = await browser.newContext(
    phone
      ? { ...devices["iPhone 14"], viewport: { width, height: 844 } }
      : { viewport: { width, height: 900 } },
  )
  // The local run stays on fixed data: the page's own outside requests get the browser tests' answers, or none.
  const refused: string[] = []
  if (!flag("--base")) {
    const { answer }: typeof import("../../../../e2e/outside.ts") = await import(
      join(root, "e2e/outside.ts")
    )
    await context.route(
      (url) => url.origin !== origin,
      async (route) => {
        const request = route.request()
        const url = new URL(request.url())
        const found = answer(request.method(), url, request.postData() ?? "")
        if (found) return route.fulfill({ contentType: found.type, body: found.body })
        refused.push(`${request.method()} ${url.origin}${url.pathname}`)
        await route.abort()
      },
    )
  }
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
  const response = await page.goto(target.href, { waitUntil: "networkidle" })
  const loading = page.locator("main .sk")
  await loading
    .first()
    .waitFor({ state: "detached", timeout: 15_000 })
    .catch(() => {})
  let emailAcceptsTyping: boolean | null = null
  const beforeSignIn = consoleMessages.length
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
  const name = [
    target.pathname.replace(/[^\w]+/g, "-").replace(/^-|-$/g, "") || "top",
    target.search.replace(/[^\w]+/g, "-").replace(/^-|-$/g, ""),
    width,
    signIn && "sign-in",
    dialog?.replace(/[^\w]+/g, "-"),
  ]
    .filter(Boolean)
    .join("-")
  mkdirSync(join(evidence, "look"), { recursive: true })
  let slug = name
  for (let n = 2; existsSync(join(evidence, "look", slug + ".json")); n++) slug = `${name}-${n}`
  await page.screenshot({
    path: join(evidence, "look", slug + ".png"),
    fullPage: false,
    // Show an opening dialog at its final position.
    animations: dialog ? "disabled" : "allow",
  })
  const placeholdersLeft = await loading.count()
  const title = await page.title()
  const text = (selector: string) =>
    page
      .locator(selector)
      .first()
      .innerText({ timeout: 1_000 })
      .catch(() => null)
  const h1 = await text("h1")
  const body = (await text("main"))?.slice(0, 400) ?? ""
  const status = response?.status() ?? 0
  const sameOrigin = new URL(page.url()).origin === origin
  const known =
    phone && emailAcceptsTyping
      ? fromPrivy(consoleMessages.slice(beforeSignIn).filter((entry) => entry.type === "error"))
      : []
  const unexpected = consoleMessages.filter(
    (entry) => entry.type === "error" && !known.includes(entry),
  )
  const unexpectedResponses = [...badResponses]
  if (expectStatus >= 400 && status === expectStatus) {
    // Allow the document's own error once, in the network and in the console.
    const drop = <T>(list: T[], own: (item: T) => boolean) => {
      const i = list.findIndex(own)
      if (i >= 0) list.splice(i, 1)
    }
    const url = response!.url()
    drop(unexpectedResponses, (entry) => entry === `${status} ${url}`)
    drop(
      unexpected,
      (entry) =>
        entry.sourceUrl === url && entry.text.includes(`responded with a status of ${status} `),
    )
  }
  const failures = [
    status !== expectStatus && `status ${status}, expected ${expectStatus}`,
    !sameOrigin && "left the selected server",
    !h1?.trim() && "the page has no h1 heading",
    emailAcceptsTyping === false && "the email field did not accept typing",
    dialogOpened === false && `the dialog ${dialog} did not open`,
    unexpected.length > 0 && `${unexpected.length} unexpected console errors`,
    pageErrors.length > 0 && `${pageErrors.length} page errors`,
    unexpectedResponses.length > 0 && `${unexpectedResponses.length} unexpected HTTP errors`,
  ].filter(Boolean)
  const report = {
    ok: failures.length === 0,
    failures,
    ...build,
    requested: target.href,
    finalUrl: page.url(),
    status,
    sameOrigin,
    engine: phone ? "webkit" : "chromium",
    viewport: page.viewportSize(),
    title,
    h1,
    body,
    placeholdersLeft,
    emailAcceptsTyping,
    dialogOpened,
    knownPrivyErrors: known.length,
    unexpectedConsoleErrors: unexpected,
    consoleMessages,
    pageErrors,
    badResponses,
    refused,
  }
  writeFileSync(join(evidence, "look", slug + ".json"), JSON.stringify(report, null, 2))
  await browser.close()
  console.log(
    JSON.stringify({ evidence: join(evidence, "look", slug + ".png"), ...report }, null, 2),
  )
  if (failures.length) fail("look failed: " + failures.join("; "))
}

async function down() {
  const run = readRun()
  const signal = (name: "SIGTERM" | "SIGKILL") => {
    if (!run || !ownMembers(run).length) return false
    process.kill(-run.pid, name)
    return true
  }
  // Follow every process now in the group, including ones that started after `up`.
  if (run) run.members = ownMembers(run)
  const signalled = signal("SIGTERM")
  for (let i = 0; run && signalled && i < 20 && ownMembers(run).length; i++) await Bun.sleep(250)
  if (signal("SIGKILL")) await Bun.sleep(500)
  const running = run ? ownMembers(run).length > 0 : false
  const portFree = !run || listener(run.port).length === 0
  // Keep run.json until the port is free, so down can run again.
  if (portFree && !running) rmSync(scratch, { recursive: true, force: true })
  console.log(
    JSON.stringify(
      {
        stopped: signalled && !running,
        portFree,
        evidence: run?.evidence ?? null,
        evidenceKept: run ? existsSync(run.evidence) : null,
      },
      null,
      2,
    ),
  )
  if (!portFree || running) fail("the port or this run's processes remain; see run.json in .local")
}

const commands: Record<Command, () => unknown> = { up, doctor, drive, look, down }
const isCommand = (name: string): name is Command => Object.hasOwn(commands, name)
if (!isCommand(command)) {
  console.log(
    "usage: verify.ts up [--mode production|pr-preview] [--port 5180] [--no-build] | doctor | drive <spec> -g title [--project p] [--label l] | look <path> [--width 1440|390] [--dialog name] [--expect-status 404] [--base url | --sign-in] | down",
  )
  process.exit(command === "help" ? 0 : 1)
}
readArguments(command)
await commands[command]()
