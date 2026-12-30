import { afterAll, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { fetchBranches, gitEnv, isOnBranch } from "../scripts/compare/branches.ts"
import {
  dataProblem,
  parsePlan,
  playwrightArgs,
  problems,
  readReport,
  renderSummary,
  type Round,
  type State,
} from "../scripts/compare/plan.ts"

const a = "a".repeat(40)
const b = "b".repeat(40)
const inputs = {
  BASE_SHA: a,
  CANDIDATE_SHA: b,
  SPECS: "header.spec.ts, pay.devnet.spec.ts",
  GREP: "",
  BROWSER: "both",
  ROUNDS: "2",
  PATHS: "/ /profile?lang=ja",
  BUILD: "public",
}
const plan = parsePlan(inputs)

describe("inputs", () => {
  test("a valid request becomes a plan", () => {
    expect(plan).toEqual({
      base: a,
      candidate: b,
      specs: ["header.spec.ts", "pay.devnet.spec.ts"],
      grep: "",
      browsers: ["chromium", "webkit"],
      rounds: 2,
      paths: ["/", "/profile?lang=ja"],
      build: "public",
    })
  })

  test.each([
    ["a short SHA", { BASE_SHA: "a3f9058" }],
    ["a branch name", { CANDIDATE_SHA: "main" }],
    ["an uppercase SHA", { BASE_SHA: "A".repeat(40) }],
    ["a SHA with a trailing newline", { BASE_SHA: a + "\n" }],
    ["no spec", { SPECS: " " }],
    ["a spec outside e2e", { SPECS: "../tests/x.spec.ts" }],
    ["a spec that is an option", { SPECS: "--config=x.spec.ts" }],
    ["a spec with shell syntax", { SPECS: "$(id).spec.ts" }],
    ["a grep with a newline", { GREP: "a\nb" }],
    ["zero rounds", { ROUNDS: "0" }],
    ["too many rounds", { ROUNDS: "11" }],
    ["another origin", { PATHS: "//example.com" }],
    ["a full URL", { PATHS: "https://example.com/" }],
    ["too many paths", { PATHS: "/ /a /b /c /d /e" }],
    ["an unknown browser", { BROWSER: "firefox" }],
    ["an unknown build", { BUILD: "pr-preview" }],
  ])("%s is rejected", (_, change) => {
    expect(() => parsePlan({ ...inputs, ...change })).toThrow()
  })

  test("a grep stays one argument and a spec matches only its own file", () => {
    const args = playwrightArgs({ ...plan, grep: "--ui; $(id)" })
    expect(args).toContain("--grep=--ui; $(id)")
    const pattern = new RegExp(args[1])
    expect(pattern.test("/tmp/compare/tests/e2e/header.spec.ts")).toBe(true)
    expect(pattern.test("/tmp/compare/tests/e2e/auth-header.spec.ts")).toBe(false)
  })
})

describe("data", () => {
  const both = { base: true, candidate: true }
  const stock = { fixed: true, coins: 100 }

  test("two sides with the same fixed coins are compared", () => {
    expect(dataProblem(both, { base: stock, candidate: stock })).toBeNull()
  })

  test.each<[string, string, Parameters<typeof dataProblem>]>([
    ["a base older than the fixed data", "基準", [{ ...both, base: false }]],
    ["a candidate older than the fixed data", "候補", [{ ...both, candidate: false }]],
    [
      "a side on other data",
      "候補",
      [both, { base: stock, candidate: { ...stock, fixed: false } }],
    ],
    [
      "two empty sides",
      "在庫が空",
      [both, { base: { ...stock, coins: 0 }, candidate: { ...stock, coins: 0 } }],
    ],
    [
      "one empty side",
      "候補の在庫が空",
      [both, { base: stock, candidate: { ...stock, coins: 0 } }],
    ],
    [
      "sides with different stocks",
      "在庫の数が違う",
      [both, { base: stock, candidate: { ...stock, coins: 12 } }],
    ],
  ])("%s is not compared, and the summary says why", (_, reason, args) => {
    const failure = dataProblem(...args)!
    expect(failure).toContain(reason)
    const summary = renderSummary(
      { plan, failure, rounds: [], shots: [] },
      { outcome: "", url: "" },
    )
    expect(summary).toContain("比較は成立していません")
    expect(summary).toContain(reason)
  })
})

describe("branch check", () => {
  const dir = mkdtempSync(join(tmpdir(), "compare-"))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const upstream = join(dir, "upstream")
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-C", upstream, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
      { encoding: "utf8", env: gitEnv },
    ).trim()
  const commit = (message: string) => {
    git("commit", "--quiet", "--allow-empty", "--no-verify", "-m", message)
    return git("rev-parse", "HEAD")
  }

  test("only ancestors of a branch pass, even when the commit itself can be fetched", () => {
    execFileSync("git", ["init", "--quiet", "--initial-branch=main", upstream], { env: gitEnv })
    git("config", "uploadpack.allowFilter", "true")
    git("config", "uploadpack.allowAnySHA1InWant", "true")
    const old = commit("old")
    const head = commit("head")
    git("checkout", "--quiet", "-b", "topic", old)
    const topic = commit("topic")
    // GitHub keeps commits like this one under refs/pull, and serves fork commits the same way.
    git("checkout", "--quiet", "--detach", head)
    const outside = commit("outside")
    git("update-ref", "refs/pull/1/head", outside)

    const repo = join(dir, "repo")
    fetchBranches(repo, `file://${upstream}`)
    for (const sha of [old, head, topic]) expect(isOnBranch(repo, sha)).toBe(true)
    expect(isOnBranch(repo, outside)).toBe(false)
    expect(isOnBranch(repo, "0".repeat(40))).toBe(false)

    execFileSync("git", ["-C", repo, "fetch", "--quiet", "origin", outside], { env: gitEnv })
    expect(isOnBranch(repo, outside)).toBe(false)
  })
})

describe("results", () => {
  const round = (side: Round["side"], n: number, result: "passed" | "failed" | "skipped") => ({
    side,
    round: n,
    tests: [{ project: "desktop-chromium", file: "header.spec.ts", title: "a | b", result }],
  })
  const complete: State = {
    plan,
    rounds: [
      round("base", 1, "failed"),
      round("candidate", 1, "passed"),
      round("base", 2, "passed"),
      round("candidate", 2, "passed"),
    ],
    shots: [{ side: "base", path: "/", view: "PC 1440", file: "1-pc-1440-base.jpg" }],
  }
  const saved = { outcome: "success", url: "https://example.com/artifact" }

  test("a failed test is counted per side and does not invalidate the comparison", () => {
    expect(problems(complete)).toEqual([])
    const summary = renderSummary(complete, saved)
    expect(summary).toContain("a &#124; b | desktop&#45;chromium | 1 | 1 | 2 | 0 | 0/0 |")
    expect(summary).toContain("(https://example.com/artifact)")
    expect(summary).toContain(
      "Linux の WebKit はフォントと描画が macOS と違うため、見た目の合否には使わない",
    )
  })

  test("a failed upload keeps the counts and says the images were not saved", () => {
    const summary = renderSummary(complete, { outcome: "failure", url: "" })
    expect(problems(complete)).toEqual([])
    expect(summary).toContain("| 1 | 1 | 2 | 0 | 0/0 |")
    expect(summary).toContain("保存できませんでした")
  })

  test("a screenshot of an error page is listed with its status and stays a valid result", () => {
    const shots = [
      { ...complete.shots[0], path: "/new", status: 404 },
      { ...complete.shots[0], side: "candidate" as const, path: "/new", status: 200 },
    ]
    expect(problems({ ...complete, shots })).toEqual([])
    const summary = renderSummary({ ...complete, shots }, saved)
    expect(summary).toContain("- 基準 &#47;new(PC 1440): HTTP 404")
    expect(summary).not.toContain("HTTP 200")
  })

  test.each<[string, State]>([
    ["a failed build", { ...complete, failure: "候補のビルドに失敗しました" }],
    ["rejected inputs", { failure: "基準SHA", rounds: [], shots: [] }],
    ["a missing round", { ...complete, rounds: complete.rounds.slice(0, 3) }],
    ["no tests at all", { ...complete, rounds: complete.rounds.map((r) => ({ ...r, tests: [] })) }],
    [
      "only skipped tests",
      {
        ...complete,
        rounds: [1, 2].flatMap((n) => [
          round("base", n, "skipped"),
          round("candidate", n, "skipped"),
        ]),
      },
    ],
    [
      "a missing screenshot",
      { ...complete, shots: [{ ...complete.shots[0], problem: "Timeout 30000ms exceeded." }] },
    ],
  ])("%s is not a valid comparison", (_, state) => {
    expect(problems(state).length).toBeGreaterThan(0)
    expect(renderSummary(state, saved)).toContain("比較は成立していません")
  })

  test("a Playwright report becomes one entry per test and project", () => {
    const report = {
      suites: [
        {
          title: "header.spec.ts",
          suites: [
            {
              title: "menu",
              specs: [
                {
                  title: "opens",
                  file: "header.spec.ts",
                  tests: [
                    { projectName: "desktop-chromium", status: "expected" },
                    { projectName: "mobile-webkit", status: "unexpected" },
                  ],
                },
              ],
            },
          ],
        },
      ],
      errors: [],
    }
    const entry = { file: "header.spec.ts", title: "menu › opens" }
    expect(readReport(report)).toEqual({
      tests: [
        { ...entry, project: "desktop-chromium", result: "passed" },
        { ...entry, project: "mobile-webkit", result: "failed" },
      ],
    })
    expect(readReport({ suites: [], errors: [{ message: "No tests found" }] }).problem).toBe(
      "No tests found",
    )
  })
})
