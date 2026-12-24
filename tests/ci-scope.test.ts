import { expect, test } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { changedFiles, classify, releaseBase } from "../scripts/ci-scope"

const modified = (path: string) => "M\0" + path + "\0"
const css = modified("src/style.css")
const purchase = modified("src/gacha/purchase.ts")
const demo = modified("src/app/trade-demo/page.tsx")

test("presentation changes skip the browser unless the author requests a full run", () => {
  expect(classify(css + modified("src/i18n/messages.ts")).tier).toBe(1)
  expect(
    classify(modified("docs/DEPLOYMENT.md") + modified("AGENTS.md") + modified("README.md")).tier,
  ).toBe(1)
  expect(classify(css, { forceFull: true }).tier).toBe(4)
  expect(classify(demo, { forceFull: true }).tier).toBe(4)
})

test("unit changes add unit tests, and display components add only their related specs", () => {
  const files = css + modified("tests/preferences.test.ts")
  expect(classify(files)).toMatchObject({ tier: 2, specs: [] })
  expect(classify(files + modified("tests/ci-scope.test.ts")).tier).toBe(4)
  expect(
    classify(files + modified("src/i18n/switcher.tsx") + modified("src/site-links.tsx")),
  ).toMatchObject({
    tier: 2,
    specs: ["header.spec.ts", "preferences.spec.ts"],
  })
  expect(classify(files + modified("src/contracts/idl/sdk/gacha.mts"))).toMatchObject({
    tier: 4,
    review: true,
  })
})

test("screen changes select the union of related specs, or the full suite if one disappears", () => {
  const market = modified("src/app/(site)/market/page.tsx")
  expect(classify(market)).toMatchObject({
    tier: 2,
    specs: ["navigation.spec.ts", "routes.spec.ts", "sort-filter.spec.ts"],
  })
  const files =
    css +
    demo +
    modified("src/app/trade-demo/amount.ts") +
    modified("src/edition/coin-photo-entry.ts")
  expect(classify(files)).toEqual({
    tier: 2,
    count: 4,
    review: false,
    specs: ["analytics.spec.ts", "routes.spec.ts", "trade-demo.spec.ts"],
  })
  expect(classify(files, { exists: (path) => path !== "e2e/routes.spec.ts" }).tier).toBe(4)
})

test("purchase, signer and session changes keep the review notice even with a higher tier", () => {
  for (const path of [
    purchase,
    modified("worker/quote-signer.ts"),
    modified("src/privy.ts"),
    modified("src/edition/deposit.ts"),
  ]) {
    expect(classify(demo + path)).toMatchObject({ tier: 3, review: true, specs: [] })
    expect(classify(path + modified("bun.lock"))).toMatchObject({
      tier: 4,
      review: true,
      specs: [],
    })
  }
})

test("empty, truncated, unknown and infrastructure changes require the full suite", () => {
  for (const diff of [
    "",
    css.slice(0, -1),
    css + "R100\0src/style.css\0",
    modified("other.css"),
    modified("worker/v3/sqlite-d1.ts"),
    modified("src/contracts/idl/sdk/gacha.mts"),
    modified("scripts/ci-scope.ts"),
    modified(".github/workflows/check.yml"),
    modified("wrangler.jsonc"),
  ]) {
    expect(classify(diff).tier).toBe(4)
  }
  expect(classify(css, { expectedCount: 2 }).tier).toBe(4)
  expect(classify(css, { expectedCount: 1 }).tier).toBe(1)
})

test("a protected file beyond 3,000 entries still requests independent review", () => {
  const paths = Array.from({ length: 3100 }, (_, i) =>
    modified("public/inventory/" + i + ".json"),
  ).join("")
  expect(classify(paths + purchase, { expectedCount: 3101 })).toEqual({
    tier: 4,
    review: true,
    count: 3101,
    specs: [],
  })
})

test("a cancelled release push cannot hide a protected deletion or rename into a light path", () => {
  const dir = mkdtempSync(join(tmpdir(), "ci-scope-"))
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=CI",
        "-c",
        "user.email=ci@example.test",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      {
        cwd: dir,
        env: { NODE_ENV: "test", PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: "1" },
        encoding: "utf8",
      },
    ).trim()
  const commit = () => {
    git("add", "-A")
    git("commit", "-q", "-m", "test")
    return git("rev-parse", "HEAD")
  }
  try {
    git("init", "-q")
    git("config", "commit.gpgsign", "false")
    mkdirSync(join(dir, "src"))
    writeFileSync(join(dir, "src/privy.ts"), "original")
    writeFileSync(join(dir, "src/wallet-ui.ts"), "old")
    const passed = commit()
    git("mv", "src/privy.ts", "src/style.css")
    git("rm", "src/wallet-ui.ts")
    const cancelled = commit()
    mkdirSync(join(dir, "docs"))
    writeFileSync(join(dir, "docs/DESIGN.md"), "update")
    const head = commit()
    expect(releaseBase(head, [], dir)).toBeUndefined()
    const base = releaseBase(head, ["unrelated", passed], dir)!
    expect(classify(changedFiles(cancelled, head, dir)).tier).toBe(1)
    const diff = changedFiles(base, head, dir)
    expect(diff.split("\0")).toContain("src/wallet-ui.ts")
    expect(diff.split("\0")).toContain("src/privy.ts")
    expect(classify(diff, { expectedCount: 3 })).toEqual({
      tier: 3,
      review: true,
      count: 3,
      specs: [],
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

function readWorkflow(name: string) {
  return Bun.YAML.parse(readFileSync(`.github/workflows/${name}.yml`, "utf8")) as {
    on: { pull_request: { types: string[] }; push?: { branches: string[] } }
    concurrency: { group: string; "cancel-in-progress": boolean | string }
    jobs: Record<
      string,
      { if?: string; needs?: string | string[]; uses?: string; steps: { run: string }[] }
    >
  }
}

const workflow = readWorkflow("check")
const decision = workflow.jobs.check.steps[0].run
const success = { result: "success" }
const skipped = { result: "skipped" }
function check(tier: string, override: Record<string, unknown> = {}, draft = false) {
  const needs = {
    classify: { ...success, outputs: { tier, review: String(tier === "3") } },
    static: success,
    build: success,
    unit: tier === "1" ? skipped : success,
    related: tier === "2" ? success : skipped,
    e2e: ["3", "4"].includes(tier) ? success : skipped,
    ...override,
  }
  return spawnSync("bash", ["-ec", decision], {
    encoding: "utf8",
    env: {
      ...process.env,
      NEEDS: JSON.stringify(needs),
      PR_DRAFT: String(draft),
      GITHUB_STEP_SUMMARY: "/dev/null",
    },
  })
}

test("check accepts only the skips selected by a successful classifier", () => {
  for (const tier of ["1", "2", "3", "4"]) expect(check(tier).status).toBe(0)
  expect(check("3").stdout).toContain("独立レビュー")
  for (const result of ["skipped", "cancelled", "failure"]) {
    expect(check("1", { classify: { result, outputs: { tier: "1" } } }).status).toBe(1)
    expect(check("4", { e2e: { result } }).status).toBe(1)
  }
  expect(check("1", { static: skipped }).status).toBe(1)
  expect(check("2", { related: skipped }).status).toBe(1)
  expect(
    check("2", {
      related: skipped,
      classify: { ...success, outputs: { tier: "2", unit_only: "true" } },
    }).status,
  ).toBe(0)
  expect(check("2", { unit: skipped }).status).toBe(1)
  expect(check("1", { e2e: { result: "cancelled" } }).status).toBe(1)
  expect(check("").status).toBe(1)
})

test("a draft fails the required check even when all preceding jobs report success", () => {
  const result = check("4", {}, true)
  expect(result.status).toBe(1)
  expect(result.stdout).toContain("ドラフトPRのため検査していません。")
})

test("draft transitions use the same cancellation group as the heavy PR workflows", () => {
  const preview = readWorkflow("pr-preview-build")
  const full = readWorkflow("full-e2e")
  for (const run of [workflow, preview]) {
    expect(run.on.pull_request.types).toEqual([
      "opened",
      "reopened",
      "synchronize",
      "ready_for_review",
      "converted_to_draft",
    ])
    expect(run.concurrency.group).not.toContain("github.event.action")
  }
  expect(preview.concurrency["cancel-in-progress"]).toBe(true)
  expect(workflow.on.push?.branches).toEqual(["main", "release/**"])
  expect(workflow.jobs.check.if).toBe("always()")
  expect(workflow.jobs.classify.if).toContain("!github.event.pull_request.draft")
  for (const job of ["static", "unit", "build", "related", "e2e"]) {
    expect(workflow.jobs[job].needs).toBe("classify")
  }
  expect(preview.jobs.build.if).toContain("!github.event.pull_request.draft")
  expect(full.on.pull_request.types).toEqual(["labeled", "converted_to_draft"])
  expect(full.concurrency["cancel-in-progress"]).toBe(true)
  expect(full.concurrency.group).toContain("github.event.action == 'converted_to_draft'")
  expect(full.jobs["full-e2e"].if).toContain("!github.event.pull_request.draft")
})

test("a newer run cancels a started check for a pull request, but not for a push", () => {
  const setting = String(workflow.concurrency["cancel-in-progress"])
  const cancelledEvent = /^\$\{\{ github\.event_name == '(\w+)' \}\}$/.exec(setting)?.[1]
  const cancels = (event: string) => event === cancelledEvent
  expect(cancels("pull_request")).toBe(true)
  expect(cancels("push")).toBe(false)
  expect(workflow.concurrency.group).toContain("github.ref")

  // A called workflow sees its caller's event, so the label run must only start from pull requests.
  const full = readWorkflow("full-e2e")
  expect(full.jobs["full-e2e"].uses).toBe("./.github/workflows/check.yml")
  expect(Object.keys(full.on).every(cancels)).toBe(true)
})
