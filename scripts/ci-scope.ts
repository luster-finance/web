import { execFileSync } from "node:child_process"
import { appendFileSync, existsSync } from "node:fs"

const presentation = new Set([
  "src/style.css",
  "src/edition/pack-opening/opening.css",
  "scripts/design-review/review.css",
  "src/i18n/messages.ts",
  "README.md",
  "AGENTS.md",
  "public/brand/apple-touch-icon.png",
  "public/brand/favicon-16.png",
  "public/brand/favicon-32.png",
  "public/brand/favicon.svg",
  "public/brand/lockup-20-ink.svg",
  "public/brand/lockup-ink.svg",
  "public/brand/mark-ink.svg",
])

const demo = ["trade-demo.spec.ts", "analytics.spec.ts"]
const related = new Map<string, string[]>([
  ["src/i18n/switcher.tsx", ["header.spec.ts", "preferences.spec.ts"]],
  ["src/site-links.tsx", ["header.spec.ts"]],
  ["src/app/trade-demo/page.tsx", demo],
  ["src/app/trade-demo/trade-demo.tsx", demo],
  ["src/app/trade-demo/amount.ts", ["trade-demo.spec.ts"]],
  [
    "src/app/(site)/market/page.tsx",
    ["navigation.spec.ts", "routes.spec.ts", "sort-filter.spec.ts"],
  ],
  ["src/app/(site)/[...path]/page.tsx", ["routes.spec.ts"]],
  ["src/edition/coin-photo-entry.ts", ["routes.spec.ts"]],
])

const reviewPaths = [
  "src/gacha/",
  "src/privy",
  "src/wallet-",
  "src/session-hint.",
  "src/account-menu.",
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

type Options = { forceFull?: boolean; expectedCount?: number; exists?: (path: string) => boolean }

// git diff --name-status -z encodes one record per change, with two paths for a rename.
export function classify(
  diff: string,
  { forceFull, expectedCount, exists = existsSync }: Options = {},
) {
  const fields = diff.split("\0")
  const terminated = fields.pop() === ""
  let tier = forceFull || !terminated ? 4 : 1
  let review = false
  let count = 0
  const specs = new Set<string>()
  for (let i = 0; i < fields.length;) {
    const status = fields[i++]
    const rename = /^R[0-9]+$/.test(status)
    if (!rename && !/^[ADMT]$/.test(status)) tier = 4
    count++
    for (let n = 0; n < (rename ? 2 : 1); n++) {
      const path = fields[i++]
      if (!path) {
        tier = 4
        break
      }
      if (presentation.has(path) || (path.startsWith("docs/") && path.endsWith(".md"))) continue
      if (
        path.startsWith("tests/") &&
        /\.test\.tsx?$/.test(path) &&
        path !== "tests/ci-scope.test.ts"
      ) {
        tier = Math.max(tier, 2)
        continue
      }
      const selected = related.get(path)
      if (path.startsWith("src/contracts/")) {
        review = true
        tier = 4
      } else if (reviewPaths.some((prefix) => path.startsWith(prefix))) {
        review = true
        tier = Math.max(tier, 3)
      } else if (selected?.length && selected.every((name) => exists("e2e/" + name))) {
        tier = Math.max(tier, 2)
        for (const name of selected) specs.add(name)
      } else tier = 4
    }
  }
  if (!count || (expectedCount !== undefined && count !== expectedCount)) tier = 4
  return { tier, review, count, specs: tier === 2 ? [...specs].sort() : [] }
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
  return git(cwd, "diff", "--find-renames", "--name-status", "-z", base, head, "--")
}

export function releaseBase(head: string, successful: string[], cwd = process.cwd()) {
  const passed = new Set(successful)
  return git(cwd, "rev-list", "--first-parent", head)
    .trim()
    .split("\n")
    .slice(1)
    .find((sha) => passed.has(sha))
}

function changes() {
  const { GITHUB_EVENT_NAME, GITHUB_SHA: head, GITHUB_REF_NAME: branch } = process.env
  if (!head) return ""
  if (GITHUB_EVENT_NAME === "pull_request") {
    return changedFiles("HEAD^1", "HEAD")
  }
  if (GITHUB_EVENT_NAME !== "push") return ""
  if (!branch) return ""
  const successful = execFileSync(
    "gh",
    [
      "api",
      "--method",
      "GET",
      "repos/{owner}/{repo}/actions/workflows/check.yml/runs",
      "-f",
      "event=push",
      "-f",
      "branch=" + branch,
      "-f",
      "status=success",
      "-F",
      "per_page=100",
      "--jq",
      ".workflow_runs[].head_sha",
    ],
    { encoding: "utf8" },
  )
  const base = releaseBase(head, successful.trim().split("\n"))
  if (!base) return ""
  console.log("Last successful push:", base)
  return changedFiles(base, head)
}

if (import.meta.main) {
  let diff = ""
  try {
    diff = changes()
  } catch {
    console.warn("::warning::Could not determine the changed files. Running the full suite.")
  }
  const expectedCount =
    process.env.GITHUB_EVENT_NAME === "pull_request" ? Number(process.env.PR_COUNT) : undefined
  const { tier, review, specs, count } = classify(diff, {
    forceFull: process.env.FORCE_FULL === "true",
    expectedCount,
  })
  console.log({ tier, review, specs, count, expectedCount })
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
