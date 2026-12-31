import { execFileSync } from "node:child_process"
import { appendFileSync, existsSync, readFileSync } from "node:fs"

import displaySurfaces from "./ci-display-surfaces.json"

const displays: Readonly<Record<string, { field: string; pattern: string; spec: string }>> =
  displaySurfaces
const fullSHA = /^[a-f0-9]{40}$/

const reviewPaths = [
  "src/gacha/",
  "src/privy",
  "src/wallet-",
  "src/session-hint.",
  "src/account-menu.",
  "src/site-menu.",
  "src/i18n/switcher.",
  "src/live-controls.",
  "src/profile-page.",
  "src/market-page.",
  "src/read-cache.",
  "src/v3/api.",
  "src/operation-notice.",
  "src/copy-button.",
  "src/app/layout.",
  "src/edition/purchase-",
  "src/edition/deposit.",
  "src/edition/draw-",
  "src/edition/free-draw-",
  "src/edition/market.",
  "src/edition/profile.",
  "src/edition/pack-reveal.",
  "src/edition/sheet.",
  "src/edition/coin-sheet.",
  "worker/gacha.",
  "worker/quote-signer.",
  "worker/settler-api.",
]

type Options = {
  forceFull?: boolean
  expectedCount?: number
  exists?: (path: string) => boolean
  readBlobs?: (path: string) => readonly [string, string] | undefined
}

// git diff --name-status -z encodes one record per change, with two paths for a rename.
export function classify(
  diff: string,
  { forceFull, expectedCount, exists = existsSync, readBlobs }: Options = {},
) {
  const fields = diff.split("\0")
  const terminated = fields.pop() === ""
  let tier = forceFull || !terminated ? 4 : 1
  let review = !terminated
  let count = 0
  const scopes = new Set<string>()
  let displayPath: string | undefined
  for (let i = 0; i < fields.length;) {
    const status = fields[i++]
    const rename = /^R[0-9]+$/.test(status)
    if (!rename && !/^[ADMT]$/.test(status)) {
      tier = 4
      review = true
    }
    count++
    for (let n = 0; n < (rename ? 2 : 1); n++) {
      const path = fields[i++]
      if (!path) {
        tier = 4
        review = true
        break
      }
      if (Object.hasOwn(displays, path) && status === "M") {
        displayPath = path
        scopes.add(path)
      } else if (
        /^[ADM]$/.test(status) &&
        (path === "README.md" || path === "AGENTS.md" || /^docs\/.+\.md$/.test(path))
      ) {
        scopes.add("docs")
      } else if (
        /^[ADM]$/.test(status) &&
        path.startsWith("tests/") &&
        /\.test\.tsx?$/.test(path) &&
        path !== "tests/ci-scope.test.ts"
      ) {
        scopes.add("unit")
        tier = Math.max(tier, 2)
      } else if (path.startsWith("src/contracts/")) {
        scopes.add("full")
        review = true
        tier = 4
      } else if (reviewPaths.some((prefix) => path.startsWith(prefix))) {
        scopes.add("full")
        review = true
        tier = Math.max(tier, 3)
      } else tier = 4
    }
  }
  if (!count || (expectedCount !== undefined && count !== expectedCount)) {
    tier = 4
    review = true
  }
  if (scopes.size > 1) tier = 4
  const specs: string[] = []
  if (tier < 3 && displayPath) {
    const { field, pattern, spec } = displays[displayPath]
    // Match the whole single-field JSON object, including duplicate-key rejection.
    const shape = new RegExp(
      String.raw`^[ \t\r\n]*\{[ \t\r\n]*"${field}"[ \t\r\n]*:[ \t\r\n]*"(${pattern})"[ \t\r\n]*\}[ \t\r\n]*$`,
    )
    const blobs = readBlobs?.(displayPath)
    const from = blobs && shape.exec(blobs[0])?.[1]
    const to = blobs && shape.exec(blobs[1])?.[1]
    const specAvailable = exists("e2e/" + spec)
    if (count === 1 && from && to && from !== to && specAvailable) {
      tier = 2
      specs.push(spec)
    } else {
      tier = 4
      if (!blobs || !specAvailable) review = true
    }
  }
  return { tier, review, count, specs }
}

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, {
    cwd,
    env: { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined },
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
}

export function changedFiles(base: string, head: string, cwd = process.cwd()) {
  return git(
    cwd,
    "diff",
    "--no-ext-diff",
    "--find-renames",
    "--name-status",
    "-z",
    base,
    head,
    "--",
  )
}

function firstParents(head: string, cwd: string) {
  return git(cwd, "rev-list", "--first-parent", head).trim().split("\n")
}

export function releaseBase(
  head: string,
  before: string,
  successful: string[],
  cwd = process.cwd(),
) {
  if (!fullSHA.test(head) || !fullSHA.test(before) || before === head) return
  const history = firstParents(head, cwd)
  const previous = history.indexOf(before)
  if (previous < 1) return
  const passed = new Set(successful)
  return history.slice(previous).find((sha) => passed.has(sha))
}

export function pullBase(head: string, base: string, source: string, cwd = process.cwd()) {
  if (![head, base, source].every((sha) => fullSHA.test(sha))) return
  const parents = git(cwd, "rev-list", "--parents", "-n", "1", head).trim()
  if (parents === `${head} ${base} ${source}`) return base
}

function readBlobs(base: string, head: string, path: string) {
  // Read immutable blobs. Regular non-executable files on both sides exclude links and mode changes.
  const read = (sha: string) => {
    const entry = git(process.cwd(), "ls-tree", sha, "--", path)
    const object = /^100644 blob ([a-f0-9]{40})\t/.exec(entry)?.[1]
    if (object) return git(process.cwd(), "cat-file", "blob", object)
  }
  const from = read(base)
  const to = read(head)
  if (from !== undefined && to !== undefined) return [from, to] as const
}

function api<T>(path: string): T {
  return JSON.parse(
    execFileSync("gh", ["api", `repos/{owner}/{repo}/${path}`], { encoding: "utf8" }),
  )
}

type Run = {
  id: number
  run_attempt: number
  head_sha: string
  head_branch: string
  event: string
  status: string
  conclusion: string | null
}

function checkedPushes(branch: string) {
  const { workflow_runs: runs } = api<{ workflow_runs: Run[] }>(
    `actions/workflows/check.yml/runs?event=push&branch=${encodeURIComponent(branch)}&per_page=100`,
  )
  const byCommit = new Map<string, Run>()
  for (const run of runs)
    if (run.event === "push" && run.head_branch === branch && !byCommit.has(run.head_sha))
      byCommit.set(run.head_sha, run)
  return byCommit
}

function changes() {
  const {
    GITHUB_EVENT_NAME,
    GITHUB_EVENT_PATH,
    GITHUB_SHA: head,
    GITHUB_REF_NAME: branch,
  } = process.env
  if (!GITHUB_EVENT_PATH || !head || git(process.cwd(), "rev-parse", "HEAD").trim() !== head) return
  const event = JSON.parse(readFileSync(GITHUB_EVENT_PATH, "utf8"))
  let base: string | undefined
  let expectedCount: number | undefined
  if (GITHUB_EVENT_NAME === "pull_request") {
    const pr = event.pull_request
    if (!Number.isInteger(pr?.changed_files) || pr.changed_files < 1) return
    expectedCount = pr.changed_files
    base = pullBase(head, pr.base?.sha, pr.head?.sha)
  } else if (GITHUB_EVENT_NAME === "push") {
    if (
      !branch ||
      event.ref !== `refs/heads/${branch}` ||
      event.after !== head ||
      event.forced !== false
    )
      return
    const byCommit = checkedPushes(branch)
    const successful = [...byCommit.values()]
      .filter((run) => run.status === "completed" && run.conclusion === "success")
      .map((run) => run.head_sha)
    base = releaseBase(head, event.before, successful)
    if (!base) return
    const run = byCommit.get(base)!
    const { jobs } = api<{ jobs: { name: string; status: string; conclusion: string | null }[] }>(
      `actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`,
    )
    const checks = jobs.filter(({ name }) => name === "check")
    if (
      checks.length !== 1 ||
      checks[0].status !== "completed" ||
      checks[0].conclusion !== "success"
    )
      return
    console.log("Last successful push:", base)
  }
  if (!base) return
  return {
    diff: changedFiles(base, head),
    expectedCount,
    readBlobs: (path: string) => readBlobs(base, head, path),
  }
}

if (import.meta.main) {
  const forceFull = process.env.FORCE_FULL === "true"
  let scope = classify("", { forceFull })
  try {
    const range = changes()
    if (range) scope = classify(range.diff, { ...range, forceFull })
    else console.warn("::warning::Could not verify the change range. Running the full suite.")
  } catch {
    console.warn("::warning::Could not verify the changed files. Running the full suite.")
  }
  const { tier, review, specs } = scope
  console.log(scope)
  // Playwright treats bare filenames as substrings, e.g. header also selects auth-header.
  const outputs = {
    tier,
    specs: specs.map((name) => "e2e/" + name).join(" "),
    review,
    unit_only: tier === 2 && !specs.length,
  }
  for (const [name, value] of Object.entries(outputs))
    appendFileSync(process.env.GITHUB_OUTPUT!, `${name}=${value}\n`)
}
