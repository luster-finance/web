// Steps of .github/workflows/compare.yml: prepare, build, measure, summary.
// Layout under $COMPARE_DIR: repo (branches), base and candidate (one build each), tests (the candidate's
// specs, pointed at one build at a time) and out (what the artifact keeps).
import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"

import { fetchBranches, isOnBranch } from "./branches.ts"
import {
  dataProblem,
  label,
  parsePlan,
  playwrightArgs,
  problems,
  readReport,
  renderSummary,
  server,
  sides,
  type Plan,
  type Round,
  type Side,
  type State,
  type Stock,
} from "./plan.ts"

const root = process.env.COMPARE_DIR
if (!root) throw new Error("Set COMPARE_DIR")
const at = (...parts: string[]) => join(root, ...parts)
const stateFile = at("out", "results.json")
const state: State = existsSync(stateFile)
  ? JSON.parse(readFileSync(stateFile, "utf8"))
  : { rounds: [], shots: [] }
const save = () => writeFileSync(stateFile, JSON.stringify(state))

const ports: Record<Side, number> = { base: 5201, candidate: 5202 }
const origin = (side: Side) => `http://127.0.0.1:${ports[side]}`

function run(cwd: string, command: string, args: string[], env: Record<string, string> = {}) {
  return spawnSync(command, args, { cwd, stdio: "inherit", env: { ...process.env, ...env } }).status
}

function prepare() {
  const plan = parsePlan(process.env)
  fetchBranches(at("repo"), `https://github.com/${process.env.GITHUB_REPOSITORY}`)
  for (const side of sides)
    if (!isOnBranch(at("repo"), plan[side]))
      throw new Error(
        `${label[side]}SHA ${plan[side]} は、このリポジトリのどのブランチにも含まれていません`,
      )
  state.plan = plan
  for (const [dir, sha] of [
    ["base", plan.base],
    ["candidate", plan.candidate],
    ["tests", plan.candidate],
  ])
    if (run(at("repo"), "git", ["worktree", "add", "--quiet", "--detach", at(dir), sha]) !== 0)
      throw new Error(`${sha}を展開できませんでした`)
  requireData()
  for (const spec of plan.specs)
    if (!existsSync(at("tests", "e2e", spec))) throw new Error(`候補にe2e/${spec}がありません`)
}

function requireData(stock?: Record<Side, Stock>) {
  const has = (side: Side) => existsSync(at(side, server))
  const problem = dataProblem({ base: has("base"), candidate: has("candidate") }, stock)
  if (problem) throw new Error(problem)
}

async function readStock(side: Side): Promise<Stock> {
  const read = (path: string) => fetch(origin(side) + path)
  const [outbound, inventory] = [
    await read("/api/e2e/outbound"),
    await read("/api/v3/inventory?limit=1"),
  ]
  const { total = 0 } = inventory.ok ? ((await inventory.json()) as { total?: number }) : {}
  return { fixed: outbound.ok, coins: total }
}

function build(plan: Plan) {
  for (const side of sides) {
    const review = plan.build === "design-review"
    const config = "scripts/design-review/wrangler.pack.jsonc"
    if (review && !existsSync(at(side, config)))
      throw new Error(`${label[side]}に${config}がないため、design-reviewをビルドできません`)
    if (run(at(side), "bun", ["install", "--frozen-lockfile", "--ignore-scripts"]) !== 0)
      throw new Error(`${label[side]}の依存を導入できませんでした`)
    const status = review
      ? run(at(side), "bunx", ["vite", "build", "--mode", "design-review"], {
          CLOUDFLARE_VITE_WRANGLER_CONFIG_PATH: config,
        })
      : run(at(side), "bun", ["run", "build"])
    if (status !== 0) throw new Error(`${label[side]}のビルドに失敗しました`)
  }
  symlinkSync(at("candidate", "node_modules"), at("tests", "node_modules"))
  const browsers = [...plan.browsers, ...(usesChrome(plan) ? ["chrome"] : [])]
  if (run(at("tests"), "bunx", ["playwright", "install", "--with-deps", ...browsers]) !== 0)
    throw new Error("ブラウザを導入できませんでした")
}

// The same pairing as check.yml: the design-review build runs desktop Chromium tests in Chrome.
const usesChrome = (plan: Plan) =>
  plan.build === "design-review" && plan.browsers.includes("chromium")

const isUp = (side: Side, plan: Plan) =>
  fetch(origin(side) + (plan.build === "public" ? "/brand/favicon.svg" : "/design-review"))
    .then((response) => response.ok)
    .catch(() => false)

async function start(side: Side, plan: Plan) {
  const log = openSync(at(`${side}.log`), "w")
  const child = spawn("node", [server, "--port", String(ports[side])], {
    cwd: at(side),
    stdio: ["ignore", log, log],
  })
  for (let second = 0; second < 30; second++) {
    if (await isUp(side, plan)) return child
    await Bun.sleep(1000)
  }
  child.kill()
  console.log(readFileSync(at(`${side}.log`), "utf8").slice(-4000))
  throw new Error(`${label[side]}のサーバーが起動しませんでした`)
}

const views = [
  { view: "PC 1440", name: "pc-1440", viewport: { width: 1440, height: 1000 }, isMobile: false },
  { view: "SP 390", name: "sp-390", viewport: { width: 390, height: 844 }, isMobile: true },
]

async function shoot(plan: Plan) {
  if (!plan.paths.length) return
  const require = createRequire(at("tests", "package.json"))
  const playwright: typeof import("@playwright/test") = require("@playwright/test")
  const { answer }: typeof import("../../e2e/outside.ts") = require("./e2e/outside.ts")
  const browser = await playwright[plan.browsers[0]].launch()
  for (const [index, path] of plan.paths.entries())
    for (const { view, name, viewport, isMobile } of views)
      for (const side of sides) {
        const file = `${index + 1}-${name}-${side}.jpg`
        const context = await browser.newContext({ viewport, isMobile, hasTouch: isMobile })
        // The page's own outside requests get the tests' fixed answers, or none.
        await context.route(
          (url) => url.origin !== origin(side),
          async (route) => {
            const request = route.request()
            const url = new URL(request.url())
            const found = answer(request.method(), url, request.postData() ?? "")
            await (found
              ? route.fulfill({ contentType: found.type, body: found.body })
              : route.abort())
          },
        )
        const page = await context.newPage()
        try {
          const response = await page.goto(origin(side) + path, { timeout: 30_000 })
          // Some requests may never settle; what is on screen after ten seconds is good enough.
          await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {})
          await page.screenshot({
            path: at("out", file),
            type: "jpeg",
            quality: 70,
            animations: "disabled",
          })
          state.shots.push({ side, path, view, file, status: response?.status() })
        } catch (error) {
          state.shots.push({ side, path, view, file, problem: firstLine(error) })
        }
        save()
        await context.close()
      }
  await browser.close()
}

function runTests(side: Side, round: number, plan: Plan): Round {
  // The specs read the build they test from these paths.
  for (const path of ["dist", "migrations", ".wrangler/client-errors"]) {
    rmSync(at("tests", path), { recursive: true, force: true })
    mkdirSync(dirname(at("tests", path)), { recursive: true })
    symlinkSync(at(side, path), at("tests", path))
  }
  const report = at("report.json")
  rmSync(report, { force: true })
  run(at("tests"), "node", ["node_modules/@playwright/test/cli.js", ...playwrightArgs(plan)], {
    BASE_URL: origin(side),
    PLAYWRIGHT_JSON_OUTPUT_FILE: report,
    ...(plan.build === "design-review" && { DESIGN_REVIEW_URL: origin(side) }),
    ...(usesChrome(plan) && { PLAYWRIGHT_CHROMIUM_CHANNEL: "chrome" }),
  })
  if (!existsSync(report)) return { side, round, tests: [], problem: "結果が出力されていません" }
  return { side, round, ...readReport(JSON.parse(readFileSync(report, "utf8"))) }
}

async function measure(plan: Plan) {
  const servers: ChildProcess[] = []
  try {
    for (const side of sides) servers.push(await start(side, plan))
    requireData({ base: await readStock("base"), candidate: await readStock("candidate") })
    await shoot(plan)
    for (let round = 1; round <= plan.rounds; round++)
      for (const side of sides) {
        if (!(await isUp(side, plan)))
          throw new Error(`${label[side]}のサーバーが${round}回目の前に止まりました`)
        const result = runTests(side, round, plan)
        state.rounds.push(result)
        save()
        const failed = result.tests.filter((test) => test.result === "failed").length
        console.log(
          `${side} ${round}/${plan.rounds}: ${result.tests.length} tests, ${failed} failed`,
        )
      }
  } finally {
    for (const child of servers) child.kill()
  }
}

function summary() {
  const { UPLOAD_OUTCOME: outcome = "", ARTIFACT_URL: url = "" } = process.env
  appendFileSync(process.env.GITHUB_STEP_SUMMARY!, renderSummary(state, { outcome, url }))
  if (problems(state).length) throw new Error("比較は成立していません。summaryを確認してください")
}

const firstLine = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).split("\n")[0]

const step = process.argv[2]
try {
  mkdirSync(at("out"), { recursive: true })
  if (step === "prepare") prepare()
  else if (step === "summary") summary()
  else if (!state.plan) throw new Error("Run prepare first")
  else if (step === "build") build(state.plan)
  else if (step === "measure") await measure(state.plan)
  else throw new Error(`Unknown step: ${step}`)
  save()
} catch (error) {
  if (step !== "summary") state.failure = firstLine(error)
  save()
  console.log(`::error::${firstLine(error)}`)
  process.exitCode = 1
}
