import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { targetBranch } from "../../scripts/release/process"

const [cli, ...args] = process.argv.slice(2)
const root = process.env.FAKE_ROOT!
const scenario = process.env.FAKE_SCENARIO
const headPath = join(root, "head")
const sha = readFileSync(headPath, "utf8")
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
const statePath = join(root, "cloud.json")
const state = JSON.parse(readFileSync(statePath, "utf8")) as {
  live: string
  latest: number
  polls: number
  refs: number
}
const save = () => writeFileSync(statePath, JSON.stringify(state))
const event = (line: string) => appendFileSync(join(root, "events"), line + "\n")
const json = (value: unknown) => console.log(JSON.stringify(value))
const fixture = join(root, "source")
const config = JSON.parse(readFileSync(join(fixture, "server/wrangler.json"), "utf8"))
const fail = () => process.exit(1)

if (cli === "git") {
  if (args.includes("ls-remote")) {
    state.refs++
    save()
    console.log(
      `${scenario === "head-moved" && state.refs > 1 ? "b".repeat(40) : sha}\trefs/heads/${targetBranch}`,
    )
  } else if (args.includes("add")) {
    const checkout = args.at(-2)!
    mkdirSync(checkout, { recursive: true })
    cpSync(join(fixture, "server/wrangler.json"), join(checkout, "wrangler.jsonc"))
    mkdirSync(join(checkout, "public"), { recursive: true })
  } else if (args.includes("merge-base")) {
    if (scenario === "not-ancestor") fail()
  } else if (args.includes("rev-parse")) console.log(sha)
  else if (!args.some((arg) => ["fetch", "diff", "remove"].includes(arg))) fail()
} else if (cli === "gh") {
  const target = args.at(-1)!
  if (target.endsWith("/pulls")) {
    json([
      {
        merge_commit_sha: sha,
        merged_at: "2026-01-01T00:00:00Z",
        base: { ref: targetBranch },
      },
    ])
  } else if (target.includes("check.yml/runs")) {
    state.polls++
    save()
    const status =
      scenario === "ci-timeout" || (scenario === "ci-wait" && state.polls === 1)
        ? "in_progress"
        : "completed"
    json({
      workflow_runs:
        scenario === "ci-missing"
          ? []
          : [
              {
                id: 1,
                run_attempt: 1,
                head_sha: sha,
                event: scenario === "ci-pr" ? "pull_request" : "push",
                head_branch: targetBranch,
                status,
                conclusion:
                  scenario === "ci-fail"
                    ? "failure"
                    : scenario === "ci-cancel"
                      ? "cancelled"
                      : status === "completed"
                        ? "success"
                        : null,
              },
            ],
    })
  } else if (target.endsWith("/jobs?per_page=100")) {
    json({
      jobs: [
        {
          id: 2,
          name: "check",
          status: "completed",
          conclusion: scenario === "ci-job-fail" ? "failure" : "success",
        },
      ],
    })
  } else fail()
} else if (cli === "wrangler") {
  const key = args.slice(0, 2).join(" ")
  if (key === "deployments status")
    json({ versions: [{ version_id: state.live, percentage: 100 }] })
  else if (key === "versions list") json([{ id: id(state.latest), number: state.latest }])
  else if (key === "versions view") {
    const n = Number(args[2].at(-1))
    const annotations = n > 1 ? JSON.parse(readFileSync(join(root, `version-${n}`), "utf8")) : {}
    json({
      id: args[2],
      number: n,
      annotations,
      resources: {
        bindings: [
          { name: "ASSETS", type: "assets" },
          ...(n === 4 ? [] : [{ name: "QUOTE_BUYERS", type: "plain_text", text: "*" }]),
        ],
        script_runtime: { compatibility_date: config.compatibility_date, compatibility_flags: [] },
        script: { handlers: ["fetch"], etag: n >= 3 ? "next" : "old" },
      },
    })
  } else if (key === "triggers deploy") {
    if (!args.includes("--dry-run")) fail()
    console.log(
      "No changes detected to routes, custom domains, cron schedules, workers.dev, or Preview URLs.",
    )
  } else if (key === "secret list") json([])
  else if (key === "versions upload") {
    if (args.includes("--dry-run")) process.exit(0)
    const tag = args[args.indexOf("--tag") + 1]
    event(`upload ${tag}`)
    state.latest++
    save()
    writeFileSync(
      join(root, `version-${state.latest}`),
      JSON.stringify({
        "workers/tag": tag,
        "workers/message": args[args.indexOf("--message") + 1],
      }),
    )
    console.log(`Worker Version ID: ${id(state.latest)}`)
  } else if (key === "versions deploy") {
    if (args.includes("--dry-run")) process.exit(0)
    const target = args.find((arg) => arg.endsWith("@100%"))!.split("@")[0]
    event(`deploy ${target}`)
    if (scenario === "restore-fails" && target === id(1)) fail()
    state.live = target
    save()
    if (scenario === "signal" && target === id(2)) process.kill(process.ppid, "SIGTERM")
    if (scenario === "crash" && target === id(2)) process.kill(process.ppid, "SIGKILL")
  } else fail()
} else if (cli === "ssh") {
  if (!args.includes("observer-test")) fail()
} else if (cli === "bun") {
  if (args[0] === "install") process.exit(0)
  if (args[1] === "deploy:dry") {
    cpSync(fixture, "dist", { recursive: true })
    const chunks = join("dist", "client/_next/static/chunks")
    mkdirSync(chunks, { recursive: true })
    writeFileSync(join(chunks, "newchunk.js"), "new")
    mkdirSync(".wrangler/client-errors", { recursive: true })
    const release = "00000000-0000-4000-8000-000000000000"
    writeFileSync(".wrangler/client-errors/build.json", JSON.stringify({ release }))
    mkdirSync(`.wrangler/client-errors/${release}`)
  } else if (args[1] === "maps:upload") {
    event("maps")
  } else if (args[0].endsWith("/checks.ts")) {
    const check = args[1]
    event(`check ${check}`)
    if (
      (check === "local" && scenario === "pause-local") ||
      (check === "bridge" && scenario === "pause-bridge")
    ) {
      while (!existsSync(join(root, "continue"))) await Bun.sleep(10)
    }
    if (check === "local" && scenario === "local-fails") {
      while (!readFileSync(join(root, "events"), "utf8").includes("-stop\n")) await Bun.sleep(5)
      fail()
    }
    if (
      (check === "bridge" &&
        ["bridge-fails", "restore-fails", "foreign"].includes(scenario ?? "")) ||
      (check === "next" && scenario === "next-fails") ||
      (check === "production" && scenario === "pages-fail")
    ) {
      if (scenario === "foreign") {
        state.live = id(9)
        save()
      }
      fail()
    }
    console.log("LUSTER_RELEASE_CHECKS " + JSON.stringify({ passed: true }))
  } else if (args[0].endsWith("stage-deploy.ts")) {
    const { stageDeploy } = await import("../../scripts/stage-deploy")
    stageDeploy(args[1], ".", args[2])
  } else if (
    !args[0].endsWith("check-public-build.ts") &&
    !args[0].endsWith("check-worker-names.ts")
  )
    fail()
} else fail()
