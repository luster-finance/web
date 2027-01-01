import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"

import { monotonicMs } from "../../scripts/release/clock"
import { mergeFailures, type PageFailure } from "../../scripts/release/page-failures"
import { targetBranch } from "../../scripts/release/process"

const [cli, ...args] = process.argv.slice(2)
const root = process.env.FAKE_ROOT!
const scenario = process.env.FAKE_SCENARIO
type Commit = {
  sha: string
  ci?: "success" | "running" | "cancelled" | "failure" | "job-failure" | "none"
  pr?: number
  /** Brought in by the merge listed before it, and descends from no older entry. */
  side?: boolean
}
// The branch, newest first. Its last entries are the live commit and older ones.
const historyPath = join(root, "history.json")
const history = JSON.parse(readFileSync(historyPath, "utf8")) as Commit[]
const setHistory = (commits: Commit[]) => writeFileSync(historyPath, JSON.stringify(commits))
const position = (sha: string) => history.findIndex((commit) => commit.sha === sha)
const newer = { sha: "e".repeat(40), pr: 9 }
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
// An upload can outlive its release process. It only changes the latest registered version.
const livePath = join(root, "live-version")
const latestPath = join(root, "latest-version")
const event = (line: string) => appendFileSync(join(root, "events"), line + "\n")
const json = (value: unknown) => console.log(JSON.stringify(value))
const fixture = join(root, "source")
const config = JSON.parse(readFileSync(join(fixture, "server/wrangler.json"), "utf8"))
function candidate() {
  const next = structuredClone(config)
  if (scenario === "binding-change") {
    next.ratelimits[0].simple.limit = 7
    next.vars.RELEASE_FLAG = "fixture-private-value"
  }
  if (scenario === "bucket-missing")
    next.r2_buckets = ["maps", "proofs"].map((name) => ({
      binding: name.toUpperCase(),
      bucket_name: `fixture-${name}`,
    }))
  if (scenario !== "measurement-missing") next.vars.GA4_MEASUREMENT_ID = "G-ABCDEFGHIJ"
  next.vars.GA4_FRAME_ORIGIN =
    scenario === "measurement-missing" ? "  " : "https://frame.example.invalid"
  return next
}
const fail = () => process.exit(1)
if (
  scenario === "queue-env" &&
  (cli === "gh" || cli === "wrangler") &&
  !process.env.RELEASE_FIXTURE_TOKEN
)
  fail()
/** Ends when the test removes its files, so that a killed release leaves no process behind. */
const resumed = async (signal = "continue") => {
  while (!existsSync(join(root, signal))) {
    if (!existsSync(root)) fail()
    await Bun.sleep(10)
  }
}

if (cli === "git") {
  if (args.includes("ls-remote")) {
    if (scenario === "github-flaky" && !existsSync(join(root, "read-failed"))) {
      writeFileSync(join(root, "read-failed"), "")
      fail()
    }
    console.log(`${history[0].sha}\trefs/heads/${targetBranch}`)
  } else if (args.includes("rev-list")) {
    const [from, to] = args.at(-1)!.split("..")
    const descendantsOnly = args.includes("--ancestry-path")
    for (const { sha, side } of history.slice(position(to), position(from)))
      if (!(descendantsOnly && side)) console.log(sha)
  } else if (args.includes("show")) {
    console.log("2026-01-01T00:00:00Z")
  } else if (args.includes("add")) {
    const checkout = args.at(-2)!
    writeFileSync(join(root, "checkout-sha"), args.at(-1)!)
    mkdirSync(checkout, { recursive: true })
    writeFileSync(join(checkout, "wrangler.jsonc"), JSON.stringify(candidate()))
    mkdirSync(join(checkout, "public"), { recursive: true })
  } else if (args.includes("merge-base")) {
    const [commit, tip] = args.slice(-2).map(position)
    if (commit < 0 || tip < 0 || commit < tip) fail()
  } else if (args.includes("rev-parse"))
    console.log(readFileSync(join(root, "checkout-sha"), "utf8"))
  else if (args.includes("diff") && scenario === "drifted-migrations")
    console.log("migrations/9999_changed.sql")
  else if (!args.some((arg) => ["fetch", "diff", "remove"].includes(arg))) fail()
} else if (cli === "gh") {
  const target = args.at(-1)!
  if (target.includes("/pulls?")) {
    json(
      history.flatMap(({ sha, pr }) =>
        pr
          ? [
              {
                number: pr,
                merge_commit_sha: sha,
                merged_at: "2026-01-02T00:00:00Z",
                updated_at: "2026-01-02T00:00:00Z",
                base: { ref: targetBranch },
              },
            ]
          : [],
      ),
    )
  } else if (target.includes("check.yml/runs")) {
    json({
      workflow_runs: history.flatMap(({ sha, ci = "success" }, id) =>
        ci === "none"
          ? []
          : [
              {
                id,
                run_attempt: 1,
                head_sha: sha,
                event: "push",
                head_branch: targetBranch,
                created_at: "2026-01-02T00:00:00Z",
                status: ci === "running" ? "in_progress" : "completed",
                conclusion: ci === "running" ? null : ci === "job-failure" ? "success" : ci,
              },
            ],
      ),
    })
  } else if (target.includes("/jobs?")) {
    const { ci } = history[Number(/runs\/(\d+)/.exec(target)![1])]
    json({
      jobs: [
        {
          id: 2,
          name: "check",
          status: "completed",
          conclusion: ci === "job-failure" ? "failure" : "success",
        },
      ],
    })
  } else fail()
} else if (cli === "wrangler") {
  const key = args.slice(0, 2).join(" ")
  if (key === "deployments status") {
    const after = readFileSync(join(root, "events"), "utf8").includes("check restored-pages\n")
    if (scenario === `manual-kill-${after ? "after" : "before"}-checks`) {
      writeFileSync(join(root, "manual-paused"), "")
      await resumed()
    }
    const outage = join(root, "failing-reads")
    if (existsSync(outage)) {
      const left = Number(readFileSync(outage, "utf8"))
      if (left > 1) writeFileSync(outage, String(left - 1))
      else unlinkSync(outage)
      fail()
    }
    const serving = readFileSync(livePath, "utf8")
    json({
      id:
        scenario === "missing-deployment-id"
          ? undefined
          : id(after && scenario === "changed-deployment" ? 101 : 100),
      versions:
        scenario === "split"
          ? [
              { version_id: serving, percentage: 99 },
              { version_id: id(3), percentage: 1 },
            ]
          : [{ version_id: serving, percentage: 100 }],
    })
  } else if (key === "versions list") {
    const latest = scenario === "untracked-upload" ? 5 : Number(readFileSync(latestPath, "utf8"))
    json([{ id: id(latest), number: latest }])
  } else if (key === "versions view") {
    const n = Number(args[2].slice(-12))
    const annotations =
      n > 1
        ? JSON.parse(readFileSync(join(root, `version-${n}`), "utf8"))
        : {
            "workers/tag": "fixture-next",
            "workers/message": scenario === "import-no-sha" ? "fixture" : "c".repeat(40),
          }
    const settings =
      n > 1
        ? JSON.parse(readFileSync(join(root, `settings-${n}`), "utf8"))
        : scenario === "live-buyers"
          ? { ...config, vars: { ...config.vars, QUOTE_BUYERS: "fixture-private-buyer" } }
          : config
    if (
      n === 2 &&
      (scenario === "changed-settings" ||
        (scenario === "changed-settings-after" && existsSync(join(root, "settings-changed"))))
    )
      settings.vars.QUOTE_BUYERS = "fixture-private-drift"
    json({
      id: args[2],
      number: n,
      annotations,
      resources: {
        bindings: [
          { name: "ASSETS", type: "assets" },
          ...(settings.r2_buckets ?? []).map(
            ({ binding, bucket_name }: { binding: string; bucket_name: string }) => ({
              name: binding,
              bucket_name,
              type: "r2_bucket",
            }),
          ),
          ...(n === 4 && scenario === "changed-secret-names"
            ? [{ name: "NEW_SECRET", type: "secret_text" }]
            : []),
          ...Object.entries(settings.vars).map(([name, text]) => ({
            name,
            type: "plain_text",
            text,
          })),
          ...settings.ratelimits.map(
            ({
              name,
              namespace_id,
              simple,
            }: {
              name: string
              namespace_id: string
              simple: { limit: number; period: number }
            }) => ({ name, namespace_id, simple, type: "ratelimit" }),
          ),
        ],
        script_runtime: { compatibility_date: config.compatibility_date, compatibility_flags: [] },
        script: { handlers: ["fetch"], etag: n >= 3 ? "next" : "old" },
      },
    })
  } else if (key === "r2 bucket") {
    if (scenario === "bucket-missing" && args[3] === "fixture-proofs") fail()
    if (scenario === "manual-bucket-missing" && args[3] === "fixture-private-bucket") fail()
    json({ name: args[3] })
  } else if (key === "triggers deploy") {
    if (!args.includes("--dry-run")) fail()
    console.log(
      "No changes detected to routes, custom domains, cron schedules, workers.dev, or Preview URLs.",
    )
  } else if (key === "versions upload") {
    if (args.includes("--dry-run")) process.exit(0)
    if (!args.includes("--no-experimental-provision")) fail()
    const tag = args[args.indexOf("--tag") + 1]
    if (
      scenario === "pause-local" &&
      tag.endsWith("-bridge") &&
      existsSync(join(root, "pause-upload"))
    ) {
      writeFileSync(join(root, "upload-paused"), "")
      await resumed("continue-upload")
    }
    const next = Number(readFileSync(latestPath, "utf8")) + 1
    writeFileSync(
      join(root, `version-${next}`),
      JSON.stringify({
        "workers/tag": tag,
        "workers/message": args[args.indexOf("--message") + 1],
      }),
    )
    cpSync(args[args.indexOf("--config") + 1], join(root, `settings-${next}`))
    writeFileSync(latestPath, String(next))
    event(`upload ${tag}${process.env.FAKE_RESTORE ? " (restore)" : ""}`)
    console.log(`Worker Version ID: ${id(next)}`)
  } else if (key === "versions deploy") {
    if (args.includes("--dry-run")) process.exit(0)
    const target = args.find((arg) => arg.endsWith("@100%"))!.split("@")[0]
    const configPath = args[args.indexOf("--config") + 1]
    const traffic = JSON.parse(readFileSync(configPath, "utf8"))
    if (Object.keys(traffic).some((name) => name !== "name")) fail()
    event(`deploy ${target}`)
    if (scenario === "next-write-late" && target === id(3)) fail()
    if (scenario === "pause-deploy" && target === id(2)) {
      await resumed()
    }
    if (scenario === "restore-fails" && target === id(1)) fail()
    if (scenario === "restore-write-outage" && target === id(1)) {
      const failures = join(root, "failed-writes")
      const count = existsSync(failures) ? Number(readFileSync(failures, "utf8")) : 0
      if (count < 6) {
        writeFileSync(failures, String(count + 1))
        fail()
      }
    }
    writeFileSync(livePath, target)
    if ((scenario === "signal" || scenario === "hangup") && target === id(2))
      process.kill(
        Number(readFileSync(join(root, "release-pid"), "utf8")),
        scenario === "signal" ? "SIGTERM" : "SIGHUP",
      )
    if (scenario === "crash" && target === id(2))
      process.kill(Number(readFileSync(join(root, "release-pid"), "utf8")), "SIGKILL")
    if (scenario === "deploy-fails-after-write" && target === id(2)) fail()
    if (scenario === "next-write-unknown" && target === id(3)) fail()
    if (scenario === "restore-reports-failure" && target === id(1)) fail()
  } else fail()
} else if (cli === "bun") {
  if (args[0] === "install") {
    if (process.env.FAKE_QUEUED) event("queue install")
    process.exit(0)
  }
  if (args[1] === "deploy:dry") {
    if (process.env.FAKE_QUEUED) event("queue build")
    if (process.env.VITE_RELEASE_FIXTURE) fail()
    cpSync(fixture, "dist", { recursive: true })
    writeFileSync(join("dist", "server/wrangler.json"), JSON.stringify(candidate()))
    const chunks = join("dist", "client/_next/static/chunks")
    mkdirSync(chunks, { recursive: true })
    if (scenario === "manifest-only") {
      const assets = join("dist", "client/_next/static", "00000000-0000-4000-8000-000000000001")
      mkdirSync(assets, { recursive: true })
      writeFileSync(join(assets, "_buildManifest.js"), "new")
    } else if (scenario !== "revert-tree") {
      // Every commit builds its own chunk.
      const sha = readFileSync(join(root, "checkout-sha"), "utf8")
      writeFileSync(join(chunks, `${sha.slice(0, 8)}.js`), sha)
    }
    mkdirSync(".wrangler/client-errors", { recursive: true })
    const release = "00000000-0000-4000-8000-000000000000"
    writeFileSync(".wrangler/client-errors/build.json", JSON.stringify({ release }))
    mkdirSync(`.wrangler/client-errors/${release}`)
  } else if (args[1] === "maps:upload") {
    if (scenario === "local-wrangler-scratch")
      while (!existsSync(join(root, "local-wrangler-started"))) await Bun.sleep(10)
    event("maps")
    if (scenario === "maps-fail") fail()
    if (scenario === "maps-flaky" && !existsSync(join(root, "maps-failed"))) {
      writeFileSync(join(root, "maps-failed"), "")
      fail()
    }
    if (scenario === "maps-slow")
      while (!readFileSync(join(root, "events"), "utf8").includes("check production"))
        await Bun.sleep(10)
    if (scenario === "maps-hang" || scenario === "maps-orphan") {
      writeFileSync(join(root, "maps-pid"), String(process.pid))
      await Bun.sleep(60_000)
    }
  } else if (args[0].endsWith("/checks.ts")) {
    const check = args[1]
    if (process.env.FAKE_QUEUED) {
      if (!process.env.LUSTER_RELEASE_CHECK_DIR) fail()
      event(`queue ${check}`)
    }
    event(`check ${check}`)
    if (check === "restored-edge" && process.env.FAKE_MANUAL) {
      const comparison = JSON.parse(readFileSync(args[3], "utf8"))
      const points = JSON.parse(process.env.LUSTER_RELEASE_OBSERVERS!)
      if (
        points.length !== 2 ||
        !["chunks/oldchunk.js", "chunks/aaaaaaaa.js"].every((file) => file in comparison.retained)
      )
        fail()
    }
    if (scenario === `manual-kill-${check}`) {
      writeFileSync(join(root, "manual-paused"), "")
      await resumed()
    }
    if (check === "restored-pages") {
      if (scenario === "changed-settings-after") writeFileSync(join(root, "settings-changed"), "")
      if (scenario === "changed-holds") appendFileSync(join(root, "store", "holds.json"), "\n")
      if (scenario === "changed-record") {
        const runs = join(root, "store", "runs")
        const rollout = JSON.parse(process.env.LUSTER_RELEASE_BRIDGE!).rollout
        appendFileSync(join(runs, rollout, "release.json"), "\n")
      }
    }
    if (scenario === "check-dry-bridge" && check === "local") {
      const manifest = JSON.parse(readFileSync(join(args[2], "assets.json"), "utf8"))
      if (!["chunks/oldchunk.js", "chunks/aaaaaaaa.js"].every((file) => file in manifest.previous))
        fail()
    }
    if (scenario === "restore-static-failure" && check === "restored-pages") {
      console.log(
        "LUSTER_RELEASE_CHECKS " +
          JSON.stringify({
            passed: false,
            failures: [],
            staticFailures: [
              {
                path: "/_next/static/chunks/abcdefgh.js",
                status: 404,
                observer: "browser",
                colo: "TST",
                version: "unknown",
                at: new Date().toISOString(),
              },
            ],
          }),
      )
      process.exit(0)
    }
    if (check === "local" && scenario === "local-wrangler-scratch") {
      const tmp = join(args[2], "bridge/dist/server/.wrangler/tmp")
      mkdirSync(tmp, { recursive: true })
      writeFileSync(join(tmp, "x.pid"), "fixture")
      writeFileSync(join(root, "local-wrangler-started"), "")
      const deadline = performance.now() + 3_000
      while (!readFileSync(join(root, "events"), "utf8").includes("-stop\n")) {
        if (performance.now() > deadline) fail()
        await Bun.sleep(10)
      }
    }
    if (check === "bridge" && scenario === "latest-moved") writeFileSync(latestPath, "5")
    if (check === "production" && scenario === "journal-fails") {
      const record = join(process.env.LUSTER_RELEASE_CHECK_DIR!, "release.json")
      mkdirSync(record + ".tmp")
    }
    if (check === "restored-pages" && scenario === "restored-foreign")
      writeFileSync(livePath, id(9))
    if (
      (check === "local" && scenario === "head-advances") ||
      (check === "bridge" && scenario === "head-advances-after-bridge")
    )
      setHistory([newer, ...history])
    if (check === "local" && scenario === "target-removed") setHistory([newer, ...history.slice(1)])
    if (check === "bridge" && scenario === "restore-read-outage")
      writeFileSync(join(root, "failing-reads"), "6")
    if (check === "bridge" && scenario === "restore-never-reads")
      writeFileSync(join(root, "failing-reads"), "1000000")
    if (
      (check === "local" && ["pause-local", "maps-orphan"].includes(scenario ?? "")) ||
      (check === "bridge" && scenario === "pause-bridge") ||
      (check === "restored-pages" && scenario === "pause-restore")
    ) {
      await resumed()
    }
    if (check === "local" && scenario === "local-fails") {
      while (!readFileSync(join(root, "events"), "utf8").includes("-stop\n")) await Bun.sleep(5)
      fail()
    }
    if (
      (check === "bridge" &&
        [
          "bridge-fails",
          "restore-fails",
          "restore-read-outage",
          "restore-write-outage",
          "restore-never-reads",
          "restore-reports-failure",
          "restored-foreign",
          "foreign",
          "maps-hang",
        ].includes(scenario ?? "")) ||
      (check === "next" && scenario === "next-fails") ||
      (check === "production" && scenario === "pages-fail")
    ) {
      if (scenario === "foreign") writeFileSync(livePath, id(9))
      fail()
    }
    const failure = (message: string, mustRestore = false): PageFailure => ({
      engine: "chromium",
      screen: "pc",
      step: "market",
      kind: "console.error",
      target: "",
      message,
      mustRestore,
    })
    let failures: PageFailure[] = []
    if (scenario === "one-page-failed" && check === "restored-pages") failures = [failure("new")]
    const diagnosticPage = scenario === "diagnostic-page" && check === "restored-pages"
    const diagnosticEdge = scenario === "diagnostic-edge" && check === "restored-edge"
    const privateDetails = `${config.account_id} fixture-private-setting fixture-private-bucket fixture-observer.example.invalid`
    if (diagnosticPage) {
      failures = [
        {
          ...failure(
            `Failed to fetch https://fixture-observer.example.invalid/home?token=fixture-query ${privateDetails}`,
          ),
          target: "fixture-observer.example.invalid/home",
        },
        { ...failure("HTTP 503"), kind: "http", step: "profile" },
      ]
    }
    const rows = diagnosticEdge
      ? [
          {
            passed: false,
            propagation: { name: "other", passed: true, failedPaths: [] },
            difference: {
              name: "other",
              passed: false,
              failedPaths: [
                "/_next/static/chunks/01.js?token=fixture-query",
                ...[2, 3, 4, 5, 6].map((n) => `/_next/static/chunks/0${n}.js`),
                "ssh://fixture-observer.example.invalid/private",
              ],
            },
          },
          {
            passed: false,
            propagation: { name: "test", passed: false, failedPaths: ["/profile"] },
          },
          {
            passed: false,
            propagation: {
              name: "fixture-observer.example.invalid",
              passed: false,
              failedPaths: ["/profile"],
            },
          },
        ]
      : undefined
    if (diagnosticPage || diagnosticEdge) console.error(privateDetails)
    if (["known-failure", "new-failure", "more-failures"].includes(scenario ?? "")) {
      if (["baseline", "production", "restored-pages"].includes(check))
        failures = [failure("old"), failure("old")]
      if (check === "production" && scenario === "more-failures") failures.push(failure("old"))
      if (check === "production" && scenario === "new-failure") failures.push(failure("new"))
    }
    if (check === "baseline" && scenario === "baseline-fails") failures = [failure("broken", true)]
    if (check === "baseline") failures = mergeFailures([failures, failures.slice(1)])
    const passed =
      check === "baseline"
        ? failures.every(({ mustRestore }) => !mustRestore)
        : !failures.length &&
          !(
            check === "restored-edge" &&
            ["one-observer-failed", "one-file-failed"].includes(scenario ?? "")
          )
    const expiry = monotonicMs()
    const promotion =
      check === "bridge" && scenario !== "promotion-missing"
        ? {
            passed:
              scenario === "promotion-false"
                ? false
                : scenario === "promotion-bad-flag"
                  ? "false"
                  : true,
            expiresAt:
              scenario === "promotion-bad-time"
                ? String(expiry + 20_000)
                : scenario === "promotion-no-time"
                  ? undefined
                  : scenario === "promotion-nan-time"
                    ? NaN
                    : expiry +
                      (scenario === "promotion-expired"
                        ? -1
                        : ["promotion-save-stalls", "promotion-child-stalls"].includes(
                              scenario ?? "",
                            )
                          ? 1_000
                          : 20_000),
          }
        : undefined
    console.log(
      "LUSTER_RELEASE_CHECKS " +
        JSON.stringify({
          passed: scenario === "diagnostics-failure" || diagnosticEdge ? false : passed,
          failures,
          rows,
          promotion,
          summary:
            diagnosticPage || diagnosticEdge
              ? privateDetails
              : scenario?.startsWith("diagnostics-")
                ? config.account_id
                : "fixture",
        }),
    )
  } else if (args[0].endsWith("stage-deploy.ts")) {
    const { stageDeploy } = await import("../../scripts/stage-deploy")
    stageDeploy(args[1], ".", args[2])
  } else if (
    !args[0].endsWith("check-public-build.ts") &&
    !args[0].endsWith("check-worker-names.ts")
  )
    fail()
} else fail()
