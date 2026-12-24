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
function candidate() {
  const next = structuredClone(config)
  if (scenario === "binding-change") {
    next.ratelimits[0].simple.limit = 7
    next.vars.RELEASE_FLAG = "fixture-private-value"
  }
  return next
}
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
    writeFileSync(join(checkout, "wrangler.jsonc"), JSON.stringify(candidate()))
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
    if (scenario === "ci-flaky" && state.polls === 1) fail()
    const status =
      scenario === "ci-timeout" || (scenario === "ci-wait" && state.polls === 1)
        ? "in_progress"
        : "completed"
    json({
      workflow_runs:
        scenario === "ci-missing" || (scenario === "ci-appears" && state.polls === 1)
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
  if (key === "deployments status") {
    if (scenario === "restore-read-flaky" && existsSync(join(root, "fail-status"))) {
      unlinkSync(join(root, "fail-status"))
      fail()
    }
    json({ versions: [{ version_id: state.live, percentage: 100 }] })
  } else if (key === "versions list") json([{ id: id(state.latest), number: state.latest }])
  else if (key === "versions view") {
    const n = Number(args[2].at(-1))
    const annotations =
      n > 1
        ? JSON.parse(readFileSync(join(root, `version-${n}`), "utf8"))
        : {
            "workers/tag": "fixture-next",
            "workers/message": scenario === "import-no-sha" ? "fixture" : "c".repeat(40),
          }
    const settings = n > 1 ? JSON.parse(readFileSync(join(root, `settings-${n}`), "utf8")) : config
    json({
      id: args[2],
      number: n,
      annotations,
      resources: {
        bindings: [
          { name: "ASSETS", type: "assets" },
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
  } else if (key === "triggers deploy") {
    if (!args.includes("--dry-run")) fail()
    console.log(
      "No changes detected to routes, custom domains, cron schedules, workers.dev, or Preview URLs.",
    )
  } else if (key === "versions upload") {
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
    cpSync(args[args.indexOf("--config") + 1], join(root, `settings-${state.latest}`))
    console.log(`Worker Version ID: ${id(state.latest)}`)
  } else if (key === "versions deploy") {
    if (args.includes("--dry-run")) process.exit(0)
    const target = args.find((arg) => arg.endsWith("@100%"))!.split("@")[0]
    const configPath = args[args.indexOf("--config") + 1]
    const traffic = JSON.parse(readFileSync(configPath, "utf8"))
    if (Object.keys(traffic).some((name) => name !== "name")) fail()
    event(`deploy ${target}`)
    if (scenario === "pause-deploy" && target === id(2)) {
      while (!existsSync(join(root, "continue"))) await Bun.sleep(10)
    }
    if (scenario === "restore-fails" && target === id(1)) fail()
    if (
      scenario === "restore-write-flaky" &&
      target === id(1) &&
      !existsSync(join(root, "fail-written"))
    ) {
      writeFileSync(join(root, "fail-written"), "")
      fail()
    }
    state.live = target
    save()
    if ((scenario === "signal" || scenario === "hangup") && target === id(2))
      process.kill(
        Number(readFileSync(join(root, "release-pid"), "utf8")),
        scenario === "signal" ? "SIGTERM" : "SIGHUP",
      )
    if (scenario === "crash" && target === id(2))
      process.kill(Number(readFileSync(join(root, "release-pid"), "utf8")), "SIGKILL")
    if (scenario === "deploy-fails-after-write" && target === id(2)) fail()
  } else fail()
} else if (cli === "bun") {
  if (args[0] === "install") process.exit(0)
  if (args[1] === "deploy:dry") {
    if (process.env.VITE_RELEASE_FIXTURE) fail()
    cpSync(fixture, "dist", { recursive: true })
    writeFileSync(join("dist", "server/wrangler.json"), JSON.stringify(candidate()))
    const chunks = join("dist", "client/_next/static/chunks")
    mkdirSync(chunks, { recursive: true })
    if (scenario === "manifest-only") {
      const assets = join("dist", "client/_next/static", "00000000-0000-4000-8000-000000000001")
      mkdirSync(assets, { recursive: true })
      writeFileSync(join(assets, "_buildManifest.js"), "new")
    } else writeFileSync(join(chunks, "newchunk.js"), "new")
    mkdirSync(".wrangler/client-errors", { recursive: true })
    const release = "00000000-0000-4000-8000-000000000000"
    writeFileSync(".wrangler/client-errors/build.json", JSON.stringify({ release }))
    mkdirSync(`.wrangler/client-errors/${release}`)
  } else if (args[1] === "maps:upload") {
    if (scenario === "local-wrangler-scratch")
      while (!existsSync(join(root, "local-wrangler-started"))) await Bun.sleep(10)
    event("maps")
  } else if (args[0].endsWith("/checks.ts")) {
    const check = args[1]
    event(`check ${check}`)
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
    if (check === "bridge" && scenario === "latest-moved") {
      state.latest = 5
      save()
    }
    if (check === "production" && scenario === "journal-fails") {
      const record = join(process.env.LUSTER_RELEASE_CHECK_DIR!, "release.json")
      mkdirSync(record + ".tmp")
    }
    if (check === "restored-pages" && scenario === "restored-foreign") {
      state.live = id(9)
      save()
    }
    if (check === "bridge" && scenario === "head-moved-after-bridge")
      writeFileSync(headPath, "b".repeat(40))
    if (check === "bridge" && scenario === "restore-read-flaky") {
      writeFileSync(join(root, "fail-status"), "")
      fail()
    }
    if (check === "bridge" && scenario === "restore-write-flaky") fail()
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
        ["bridge-fails", "restore-fails", "restored-foreign", "foreign"].includes(
          scenario ?? "",
        )) ||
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
