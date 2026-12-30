import { expect, test } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { changedFiles, classify } from "../scripts/ci-scope"

const modified = (path: string) => "M\0" + path + "\0"
const css = modified("src/style.css")
const purchase = modified("src/gacha/purchase.ts")
const demo = modified("src/app/trade-demo/page.tsx")
const pager = modified("src/edition/profile-pagination-label.json")
const notFound = modified("src/edition/not-found-display.json")
const before = '{"separator":" of "}'
const after = '{"separator":" / "}'
const proof = {
  readBlobs: () => [before, after] as const,
  exists: (path: string) => path === "e2e/profile-pagination.spec.ts",
}

test("the Profile page indicator waits for the browser test that presses both paging buttons", () => {
  expect(classify(pager, proof)).toMatchObject({
    tier: 2,
    specs: ["profile-pagination.spec.ts"],
  })
  expect(classify(pager, { ...proof, forceFull: true }).tier).toBe(4)
  expect(classify(pager, { ...proof, exists: () => false }).tier).toBe(4)
})

test("a 404 heading change waits for the browser test that recovers through Market", () => {
  const options = {
    readBlobs: () => ['{"heading":"Page not found"}', '{"heading":"Page Not Found"}'] as const,
    exists: (path: string) => path === "e2e/not-found-recovery.spec.ts",
  }
  expect(classify(notFound, options)).toMatchObject({
    tier: 2,
    review: false,
    specs: ["not-found-recovery.spec.ts"],
  })
  expect(classify(notFound + pager, options).tier).toBe(4)
  expect(classify(notFound, { ...options, exists: () => false })).toMatchObject({
    tier: 4,
    review: true,
  })
  const unrelatedHeading = () => ['{"heading":"Page not found"}', '{"heading":"Sign in"}'] as const
  expect(classify(notFound, { ...options, readBlobs: unrelatedHeading }).tier).toBe(4)
})

test("unknown, malformed or mixed display data cannot hide a change in how the site works", () => {
  for (const blobs of [
    undefined,
    [before, before],
    [before, '{"separator":" hidden text that could move Next "}'],
    [before, '{"separator":" / ","nextPage":1}'],
    [before, '{"separator":" of ","separator":" / "}'],
  ] as const) {
    expect(classify(pager, { ...proof, readBlobs: () => blobs }).tier).toBe(4)
  }
  for (const diff of [
    pager + css,
    pager + modified("src/edition/pack-opening/opening.css"),
    pager + modified("src/i18n/messages.ts"),
    pager + modified("src/app/(site)/market/page.tsx"),
    pager + modified("bun.lock"),
    pager + modified("package.json"),
    pager + modified("migrations/0001.sql"),
    pager + modified("src/contracts/idl/sdk/gacha.mts"),
    pager + modified("docs/TECHNOLOGY.md"),
  ])
    expect(classify(diff, proof).tier).toBe(4)
  expect(classify(pager + purchase, proof)).toMatchObject({ tier: 4, review: true })
  expect(classify(pager + modified("src/privy-provider.ts"), proof)).toMatchObject({
    tier: 4,
    review: true,
  })
})

test("documentation skips the browser while shared styling and copy must prove their impact", () => {
  for (const path of [
    "src/style.css",
    "src/edition/pack-opening/opening.css",
    "src/i18n/messages.ts",
    "public/brand/favicon.svg",
  ])
    expect(classify(modified(path)).tier).toBe(4)
  expect(
    classify(modified("docs/DEPLOYMENT.md") + modified("AGENTS.md") + modified("README.md")).tier,
  ).toBe(1)
  expect(classify(css, { forceFull: true }).tier).toBe(4)
  expect(classify(demo, { forceFull: true }).tier).toBe(4)
})

test("changes only to unit tests run the unit suite", () => {
  const files = modified("tests/preferences.test.ts")
  expect(classify(files)).toMatchObject({ tier: 2, specs: [] })
  expect(classify(files + modified("tests/ci-scope.test.ts")).tier).toBe(4)
  expect(classify(files + modified("src/site-links.tsx"))).toMatchObject({
    tier: 4,
    specs: [],
  })
  expect(classify(files + modified("src/contracts/idl/sdk/gacha.mts"))).toMatchObject({
    tier: 4,
    review: true,
  })
})

test("a reader-facing component path alone cannot establish which interactions changed", () => {
  for (const path of [
    "src/app/(site)/market/page.tsx",
    "src/app/trade-demo/amount.ts",
    "src/edition/coin-photo-entry.ts",
  ])
    expect(classify(modified(path)).tier).toBe(4)
})

test("purchase, signer and session changes keep the review notice even with a higher tier", () => {
  for (const path of [
    purchase,
    modified("worker/quote-signer.ts"),
    modified("src/privy.ts"),
    modified("src/edition/deposit.ts"),
    // The menu holds the account's rows, and only the full suite signs in.
    modified("src/i18n/switcher.tsx"),
    modified("src/site-menu.ts"),
  ]) {
    expect(classify(path)).toMatchObject({ tier: 3, review: true, specs: [] })
    expect(classify(demo + path)).toMatchObject({ tier: 4, review: true, specs: [] })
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
  expect(classify(pager, { ...proof, expectedCount: 2 })).toMatchObject({ tier: 4, review: true })
  expect(classify(pager, { ...proof, expectedCount: 1 }).tier).toBe(2)
  for (const diff of ["", css.slice(0, -1), "R100\0src/style.css\0", "unknown\0file\0"]) {
    expect(classify(diff)).toMatchObject({ tier: 4, review: true })
  }
})

const scopeScript = resolve("scripts/ci-scope.ts")
function inRepository(
  run: (dir: string, git: (...args: string[]) => string, commit: () => string) => void,
) {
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
    writeFileSync(join(dir, ".git/info/exclude"), "/event.json\n/output\n/gh\n")
    run(dir, git, commit)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function readWorkflow(name: string) {
  return Bun.YAML.parse(readFileSync(`.github/workflows/${name}.yml`, "utf8")) as {
    on: Record<string, unknown>
    concurrency: { group: string; "cancel-in-progress": boolean | string }
    jobs: Record<string, { if?: string; uses?: string; steps: { run: string }[] }>
  }
}

function scopeEvent(
  dir: string,
  head: string,
  kind: "pull_request" | "push",
  event: object,
  forceFull = false,
) {
  const input = join(dir, "event.json")
  const output = join(dir, "output")
  writeFileSync(input, JSON.stringify(event))
  writeFileSync(output, "")
  execFileSync(process.execPath, [scopeScript], {
    cwd: dir,
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      GITHUB_EVENT_NAME: kind,
      GITHUB_EVENT_PATH: input,
      GITHUB_SHA: head,
      GITHUB_REF_NAME: "main",
      GITHUB_OUTPUT: output,
      FORCE_FULL: String(forceFull),
    },
  })
  return readFileSync(output, "utf8").trim().split("\n")
}

function pagerFixture(dir: string) {
  mkdirSync(join(dir, "src/edition"), { recursive: true })
  mkdirSync(join(dir, "e2e"))
  writeFileSync(join(dir, "e2e/profile-pagination.spec.ts"), "")
  writeFileSync(join(dir, "src/edition/profile-pagination-label.json"), before)
  return (value: string) =>
    writeFileSync(join(dir, "src/edition/profile-pagination-label.json"), value)
}

test("PR classification proves the exact merge parents and refuses incomplete diffs", () => {
  inRepository((dir, git, commit) => {
    const label = pagerFixture(dir)
    const base = commit()
    label(after)
    const source = commit()
    const merge = git("commit-tree", "HEAD^{tree}", "-p", base, "-p", source, "-m", "merge")
    git("checkout", "-q", "--detach", merge)
    const pull = { base: { sha: base }, head: { sha: source }, changed_files: 1 }
    const run = (overrides: object = {}, full = false) =>
      scopeEvent(dir, merge, "pull_request", { pull_request: { ...pull, ...overrides } }, full)
    expect(run()).toContain("specs=e2e/profile-pagination.spec.ts")
    expect(run({}, true)).toContain("tier=4")
    for (const result of [
      run({ changed_files: 2 }),
      run({ changed_files: undefined }),
      run({ base: { sha: source } }),
      run({ head: { sha: base } }),
      scopeEvent(dir, source, "pull_request", { pull_request: pull }),
    ]) {
      expect(result).toContain("tier=4")
      expect(result).toContain("review=true")
    }
  })
})

test("a cancelled main push cannot hide a sign-in rename or a missing required check", () => {
  inRepository((dir, git, commit) => {
    const label = pagerFixture(dir)
    writeFileSync(join(dir, "src/privy.ts"), "original")
    const base = commit()
    const passed = {
      id: 1,
      run_attempt: 1,
      event: "push",
      head_branch: "main",
      head_sha: base,
      status: "completed",
      conclusion: "success",
    }
    const github = (runs: object[], result = "success") => {
      writeFileSync(
        join(dir, "gh"),
        `#!/bin/sh
case "$2" in
  */workflows/check.yml/runs*) printf '%s\\n' '${JSON.stringify({ workflow_runs: runs })}';;
  */attempts/1/jobs*) printf '%s\\n' '${JSON.stringify({
    jobs: [{ name: "check", status: "completed", conclusion: result }],
  })}';;
  *) exit 1;;
esac
`,
        { mode: 0o755 },
      )
    }
    label(after)
    const display = commit()
    const event = { ref: "refs/heads/main", forced: false, before: base, after: display }
    github([passed])
    expect(scopeEvent(dir, display, "push", event)).toContain("tier=2")
    const mismatched = scopeEvent(dir, display, "push", { ...event, before: "a".repeat(40) })
    expect(mismatched).toContain("tier=4")
    expect(mismatched).toContain("review=true")
    expect(scopeEvent(dir, display, "push", { ...event, forced: true })).toContain("tier=4")
    github([passed], "skipped")
    expect(scopeEvent(dir, display, "push", event)).toContain("tier=4")
    expect(scopeEvent(dir, display, "push", event)).toContain("review=true")
    github([{ ...passed, conclusion: "failure" }, passed])
    expect(scopeEvent(dir, display, "push", event)).toContain("tier=4")
    github([passed])
    git("mv", "src/privy.ts", "src/style.css")
    const cancelled = commit()
    label(before)
    const head = commit()
    expect(changedFiles(cancelled, head, dir)).toBe(pager)
    expect(changedFiles(base, head, dir)).toContain("src/privy.ts")
    expect(scopeEvent(dir, head, "push", { ...event, before: cancelled, after: head })).toEqual([
      "tier=4",
      "specs=",
      "review=true",
      "unit_only=false",
    ])
  })
})

const workflow = readWorkflow("check")
const decision = workflow.jobs.check.steps[0].run
const success = { result: "success" }
const skipped = { result: "skipped" }

test("a related job only reports verification for the registered spec on both browsers", () => {
  const dir = mkdtempSync(join(tmpdir(), "ci-display-"))
  try {
    // Feed the workflow reports that Playwright could produce, without starting a browser here.
    writeFileSync(join(dir, "bunx"), "#!/bin/sh\nexit 0\n", { mode: 0o755 })
    const report = join(dir, "playwright.json")
    const output = join(dir, "output")
    const step = workflow.jobs.related.steps.find(({ run }) => run?.includes("verified_spec="))!
    const spec = "not-found-recovery.spec.ts"
    const browsers = ["desktop-chromium", "mobile-webkit"]
    const run = (selection: string, file: string, projects: string[]) => {
      writeFileSync(output, "")
      writeFileSync(
        report,
        JSON.stringify({
          suites: [{ file, specs: [{ tests: projects.map((projectName) => ({ projectName })) }] }],
          stats: { expected: projects.length, skipped: 0, unexpected: 0, flaky: 0 },
        }),
      )
      return spawnSync("bash", ["-ec", step.run], {
        env: {
          ...process.env,
          PATH: dir + ":" + process.env.PATH,
          SPECS: "e2e/" + selection,
          GITHUB_OUTPUT: output,
          PLAYWRIGHT_JSON_OUTPUT_FILE: report,
        },
      }).status
    }
    expect(run(spec, spec, browsers)).toBe(0)
    expect(readFileSync(output, "utf8")).toBe("verified_spec=e2e/" + spec + "\n")
    expect(run(spec, "profile-pagination.spec.ts", browsers)).toBe(1)
    expect(run(spec, spec, [browsers[0], browsers[0]])).toBe(1)
    expect(run("unregistered.spec.ts", "unregistered.spec.ts", browsers)).toBe(1)
    expect(readFileSync(output, "utf8")).toBe("")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

function check(tier: string, override: Record<string, unknown> = {}, draft = false) {
  const needs = {
    classify: {
      ...success,
      outputs: {
        tier,
        review: String(tier === "3"),
        unit_only: "false",
        specs: tier === "2" ? "e2e/profile-pagination.spec.ts" : "",
      },
    },
    static: success,
    build: success,
    unit: tier === "1" ? skipped : success,
    related:
      tier === "2"
        ? { ...success, outputs: { verified_spec: "e2e/profile-pagination.spec.ts" } }
        : skipped,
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
  // GitHub counts a skipped required check as passed.
  expect(workflow.jobs.check.if).toBe("always()")
  for (const tier of ["1", "2", "3", "4"]) expect(check(tier).status).toBe(0)
  expect(check("3").stdout).toContain("独立レビュー")
  expect(
    check("4", {
      classify: { ...success, outputs: { tier: "4", review: "true", unit_only: "false" } },
    }).stdout,
  ).toContain("変更範囲を照合できない")
  for (const result of ["skipped", "cancelled", "failure"]) {
    expect(check("1", { classify: { result, outputs: { tier: "1" } } }).status).toBe(1)
    expect(check("4", { e2e: { result } }).status).toBe(1)
  }
  expect(check("1", { static: skipped }).status).toBe(1)
  expect(check("2", { related: skipped }).status).toBe(1)
  expect(
    check("2", {
      related: skipped,
      classify: { ...success, outputs: { tier: "2", unit_only: "true", specs: "" } },
    }).status,
  ).toBe(0)
  expect(check("2", { unit: skipped }).status).toBe(1)
  expect(check("1", { e2e: { result: "cancelled" } }).status).toBe(1)
  expect(check("").status).toBe(1)
})

test("the merge and release check refuses a missing browser selection or a partial browser result", () => {
  const classifyOutput = (specs: string | undefined, unitOnly: string) => ({
    ...success,
    outputs: { tier: "2", review: "false", specs, unit_only: unitOnly },
  })
  expect(check("2", { classify: classifyOutput("", "false") }).status).toBe(1)
  expect(check("2", { classify: classifyOutput(undefined, "false") }).status).toBe(1)
  expect(
    check("2", {
      classify: classifyOutput("e2e/not-found-recovery.spec.ts", "false"),
      related: { ...success, outputs: { verified_spec: "e2e/not-found-recovery.spec.ts" } },
    }).status,
  ).toBe(0)
  expect(check("2", { classify: classifyOutput("e2e/unregistered.spec.ts", "false") }).status).toBe(
    1,
  )
  expect(check("2", { related: success }).status).toBe(1)
  expect(
    check("2", { classify: classifyOutput("e2e/profile-pagination.spec.ts", "") }).status,
  ).toBe(1)
  expect(check("2", { related: { result: "failure" } }).status).toBe(1)
  expect(check("2", { related: { result: "cancelled" } }).status).toBe(1)
})

test("GitHub may omit the empty selection when all required checks already ran", () => {
  for (const tier of ["1", "3", "4"])
    expect(
      check(tier, {
        classify: { ...success, outputs: { tier, review: "false", unit_only: "false" } },
      }).status,
    ).toBe(0)
  expect(
    check("2", {
      classify: { ...success, outputs: { tier: "2", review: "false", unit_only: "true" } },
      related: skipped,
    }).status,
  ).toBe(0)
})

test("a draft fails the required check even when all preceding jobs report success", () => {
  const result = check("4", {}, true)
  expect(result.status).toBe(1)
  expect(result.stdout).toContain("ドラフトPRのため検査していません。")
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
