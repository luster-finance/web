// The inputs and the result table of the Compare workflow. No processes, network or files here.

export const sides = ["base", "candidate"] as const
export type Side = (typeof sides)[number]

export type Plan = {
  base: string
  candidate: string
  build: "public" | "design-review"
  specs: string[]
  grep: string
  browsers: ("chromium" | "webkit")[]
  rounds: number
  paths: string[]
}
export type TestRun = {
  project: string
  file: string
  title: string
  result: "passed" | "failed" | "skipped"
}
export type Round = { side: Side; round: number; tests: TestRun[]; problem?: string }
export type Shot = {
  side: Side
  path: string
  view: string
  file: string
  status?: number
  problem?: string
}
export type State = {
  plan?: Plan
  // An input, a build or a start that failed. A failed test is a result, not a failure of the comparison.
  failure?: string
  rounds: Round[]
  shots: Shot[]
}

export const label: Record<Side, string> = { base: "基準", candidate: "候補" }
const list = (value = "") => value.split(/[\s,]+/).filter(Boolean)

function choice<T extends string>(name: string, value: string | undefined, allowed: readonly T[]) {
  const found = allowed.find((option) => option === value)
  if (!found)
    throw new Error(`${name}は${allowed.join(" / ")}から選んでください: ${JSON.stringify(value)}`)
  return found
}

export function parsePlan(env: Record<string, string | undefined>): Plan {
  const sha = (name: string, value = "") => {
    if (!/^[0-9a-f]{40}$/.test(value))
      throw new Error(`${name}は小文字の16進数40桁で指定してください: ${JSON.stringify(value)}`)
    return value
  }
  const base = sha("基準SHA", env.BASE_SHA)
  const candidate = sha("候補SHA", env.CANDIDATE_SHA)

  const specs = list(env.SPECS)
  if (!specs.length || specs.length > 10) throw new Error("specは1から10ファイルで指定してください")
  for (const spec of specs)
    if (!/^[a-z0-9][a-z0-9.-]*\.spec\.ts$/.test(spec))
      throw new Error(`specはe2e/直下のファイル名で指定してください: ${JSON.stringify(spec)}`)

  const grep = env.GREP ?? ""
  if (grep.length > 200 || /\p{Cc}/u.test(grep))
    throw new Error("grepは制御文字を含まない200文字以内で指定してください")

  if (!/^([1-9]|10)$/.test(env.ROUNDS ?? "")) throw new Error("回数は1から10で指定してください")

  const paths = list(env.PATHS)
  if (paths.length > 5) throw new Error("撮影するパスは5件までです")
  for (const path of paths)
    if (!/^\/(?!\/)[\w\-./?=&%]*$/.test(path))
      throw new Error(`撮影するパスは/で始めてください: ${JSON.stringify(path)}`)

  const browser = choice("ブラウザ", env.BROWSER, ["chromium", "webkit", "both"])
  return {
    base,
    candidate,
    build: choice("ビルド", env.BUILD, ["public", "design-review"]),
    specs,
    grep,
    browsers: browser === "both" ? ["chromium", "webkit"] : [browser],
    rounds: Number(env.ROUNDS),
    paths,
  }
}

/** Serves a build with fixed data. Both commits need it, so that both sides show the same coins. */
export const server = "e2e/serve.ts"

/** What a side's running Worker says about its data. */
export type Stock = { fixed: boolean; coins: number }

/** Why the two sides cannot be compared, or null. Two empty markets look the same whatever changed. */
export function dataProblem(
  hasServer: Record<Side, boolean>,
  stock?: Record<Side, Stock>,
): string | null {
  for (const side of sides)
    if (!hasServer[side])
      return `${label[side]}に${server}がなく、固定データで開けないため、比較しません。${server}を含むコミットを選んでください`
  if (!stock) return null
  for (const side of sides) {
    if (!stock[side].fixed)
      return `${label[side]}のサーバーが固定データで動いていないため、比較しません`
    if (!stock[side].coins) return `${label[side]}の在庫が空のため、比較しません`
  }
  if (stock.base.coins !== stock.candidate.coins)
    return `在庫の数が違うため、比較しません。${label.base}は${stock.base.coins}枚、${label.candidate}は${stock.candidate.coins}枚です`
  return null
}

// Playwright reads each file argument as a pattern, so header.spec.ts alone would also run auth-header.spec.ts.
export const playwrightArgs = (plan: Plan) => [
  "test",
  ...plan.specs.map((spec) => `/e2e/${spec.replaceAll(".", "\\.")}$`),
  ...plan.browsers.map((browser) => `--project=*-${browser}`),
  ...(plan.grep ? [`--grep=${plan.grep}`] : []),
  "--retries=0",
  "--reporter=json",
]

type Suite = {
  title: string
  suites?: Suite[]
  specs?: { title: string; file: string; tests: { projectName: string; status: string }[] }[]
}
export type Report = { suites: Suite[]; errors: { message?: string }[] }

const results: Record<string, TestRun["result"]> = { expected: "passed", skipped: "skipped" }

export function readReport(report: Report): Pick<Round, "tests" | "problem"> {
  const tests: TestRun[] = []
  const walk = (suite: Suite, parents: string[]) => {
    for (const spec of suite.specs ?? [])
      for (const { projectName, status } of spec.tests)
        tests.push({
          project: projectName,
          file: spec.file,
          title: [...parents, spec.title].join(" › "),
          result: results[status] ?? "failed",
        })
    for (const child of suite.suites ?? []) walk(child, [...parents, child.title])
  }
  for (const suite of report.suites) walk(suite, [])
  if (!report.errors.length) return { tests }
  return { tests, problem: report.errors[0].message ?? "理由は不明です" }
}

type Count = { passed: number; failed: number; skipped: number }
type Row = Omit<TestRun, "result"> & Record<Side, Count>

// Tests whose failure counts differ come first, then the other failures.
export function tally(rounds: Round[]) {
  const rows = new Map<string, Row>()
  const empty = (): Count => ({ passed: 0, failed: 0, skipped: 0 })
  for (const { side, tests } of rounds)
    for (const { project, file, title, result } of tests) {
      const key = JSON.stringify([project, file, title])
      const row = rows.get(key) ?? { project, file, title, base: empty(), candidate: empty() }
      row[side][result]++
      rows.set(key, row)
    }
  const order = ({ base, candidate }: Row) =>
    base.failed !== candidate.failed ? 0 : base.failed ? 1 : 2
  return [...rows.values()].sort((a, b) => order(a) - order(b))
}

// Reasons the comparison is unusable. Test failures are not among them.
export function problems({ plan, failure, rounds, shots }: State): string[] {
  if (failure) return [failure]
  if (!plan) return ["入力の確認が終わっていません"]
  const found: string[] = []
  for (const side of sides) {
    const own = rounds.filter((round) => round.side === side)
    if (own.length < plan.rounds)
      found.push(`${label[side]}は${plan.rounds}回のうち${own.length}回で止まりました`)
    for (const { round, problem } of own)
      if (problem) found.push(`${label[side]}の${round}回目でPlaywrightのエラー: ${problem}`)
    if (!own.some(({ tests }) => tests.some(({ result }) => result !== "skipped")))
      found.push(`${label[side]}で動いた試験は0件です`)
  }
  for (const { side, path, view, problem } of shots)
    if (problem) found.push(`${label[side]}の${path}(${view})を撮影できませんでした: ${problem}`)
  return found
}

// Test titles and errors come from the compared commits, so every punctuation mark is encoded.
const text = (value: string) =>
  value
    .replace(/\s+/g, " ")
    .slice(0, 400)
    .replace(/[!-/:-@[-`{-~]/g, (mark) => `&#${mark.charCodeAt(0)};`)

const maxRows = 500

export function renderSummary(state: State, upload: { outcome: string; url: string }) {
  const { plan } = state
  const found = problems(state)
  const rows = tally(state.rounds)
  const total = (side: Side, result: keyof Count) =>
    rows.reduce((sum, row) => sum + row[side][result], 0)
  const both = (cell: (side: Side) => string | number) => sides.map(cell).join(" | ")
  const lines = ["# 基準と候補の比較", ""]

  if (found.length)
    lines.push("**比較は成立していません。**", "", ...found.map((line) => `- ${text(line)}`), "")
  else lines.push("比較は最後まで動きました。試験の合否は下の表で確認してください。", "")

  if (plan)
    lines.push(
      "| | 基準 | 候補 |",
      "| --- | --- | --- |",
      `| SHA | ${both((side) => plan[side])} |`,
      `| 動かした回数 | ${both((side) => state.rounds.filter((round) => round.side === side).length)} |`,
      `| 成功 | ${both((side) => total(side, "passed"))} |`,
      `| 失敗 | ${both((side) => total(side, "failed"))} |`,
      `| skip | ${both((side) => total(side, "skipped"))} |`,
      "",
      `指定: ${text(plan.specs.join(" "))}、grep ${plan.grep ? text(plan.grep) : "なし"}、${plan.browsers.join("と")}、${plan.build}のビルド、各${plan.rounds}回`,
      "",
    )

  if (rows.length) {
    lines.push(
      "## 試験ごとの回数",
      "",
      "失敗数が違う試験を先に並べています。",
      "",
      "| 試験 | project | 基準 成功 | 基準 失敗 | 候補 成功 | 候補 失敗 | skip(基準/候補) |",
      "| --- | --- | ---: | ---: | ---: | ---: | ---: |",
    )
    for (const { project, file, title, base, candidate } of rows.slice(0, maxRows))
      lines.push(
        `| ${text(`${file} › ${title}`)} | ${text(project)} | ${base.passed} | ${base.failed} | ${candidate.passed} | ${candidate.failed} | ${base.skipped}/${candidate.skipped} |`,
      )
    if (rows.length > maxRows) lines.push("", `残り${rows.length - maxRows}件は省略しました。`)
    lines.push("")
  }

  const taken = state.shots.filter((shot) => !shot.problem).length
  // An error page can be what the comparison is about, so it is reported and is not a problem.
  const notOk = state.shots.filter(({ status }) => status && (status < 200 || status > 299))
  lines.push("## スクリーンショット", "")
  if (!plan?.paths.length) lines.push("撮影するパスの指定はありません。")
  else if (!taken) lines.push("撮影できた画像はありません。")
  else if (upload.outcome === "success")
    lines.push(`${taken}枚を[成果物](${upload.url})に保存しました。1日で消えます。`)
  else
    lines.push(
      `**${taken}枚を撮影しましたが、保存できませんでした。** 成果物のアップロードに失敗しました(容量不足など)。上の件数には影響しません。`,
    )

  if (notOk.length)
    lines.push(
      "",
      "次の画像は、200番台以外の応答を撮影したものです。",
      "",
      ...notOk.map(
        ({ side, path, view, status }) => `- ${label[side]} ${text(path)}(${view}): HTTP ${status}`,
      ),
    )

  lines.push(
    "",
    "## 前提",
    "",
    "- 基準と候補のどちらにも、候補のコミットにあるspec、Playwrightの設定、試験用の依存を使っています。違うのはビルドしたアプリだけです。候補で足した機能の試験は、基準では失敗します。",
    "- 同じrunnerで、基準、候補の順に交互に動かしています。再試行はしません。",
    "- jobの成功は、比較が最後まで動いたことを示します。試験が全部通ったという意味ではありません。",
    "- Linux の WebKit はフォントと描画が macOS と違うため、見た目の合否には使わない。",
    "",
  )
  return lines.join("\n")
}
