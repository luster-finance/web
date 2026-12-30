import { execFileSync } from "node:child_process"

const repository = "luster-finance/web"
const host = "luster-web-pr-preview.yamadaasuma.workers.dev"
const marker = "<!-- luster-web-pr-preview -->"
const shaPattern = /^[0-9a-f]{40}$/
const versionPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

async function metadata(origin: string) {
  try {
    const response = await fetch(origin + "/__pr-preview", {
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    })
    if (response.ok) return (await response.json()) as { sha?: string; version?: string }
  } catch {
    // The URL may still be provisioning or there may be no Preview for this PR yet.
  }
}

export async function fixedPreview(number: number, sha: string) {
  const alias = await metadata(`https://pr-${number}-${host}`)
  if (alias?.sha !== sha || !alias.version || !versionPattern.test(alias.version)) return
  const fixed = `https://${alias.version.slice(0, 8)}-${host}`
  const deployment = await metadata(fixed)
  if (deployment?.sha === sha && deployment.version === alias.version) return fixed
}

function gh<T>(path: string, ...args: string[]): T {
  return JSON.parse(execFileSync("gh", ["api", path, ...args], { encoding: "utf8" })) as T
}

type Pull = {
  number: number
  state: string
  head: { ref: string; sha: string; repo?: { full_name: string } }
}
type Comment = { id: number; body: string; user: { login: string }; html_url: string }

function eligible(pr: Pull, branch: string | undefined) {
  return (
    pr.state === "open" &&
    pr.head.repo?.full_name === repository &&
    (branch === undefined || pr.head.ref === branch) &&
    shaPattern.test(pr.head.sha)
  )
}

async function updateComment(
  number: number,
  branch: string | undefined,
  runUrl: string,
  api: typeof gh,
) {
  const pull = () => api<Pull>(`repos/${repository}/pulls/${number}`)
  const commentsPath = `repos/${repository}/issues/${number}/comments`
  for (let attempt = 0; attempt < 3; attempt++) {
    const pr = pull()
    if (!eligible(pr, branch)) return
    const comments = api<Comment[][]>(commentsPath, "--paginate", "--slurp")
    const comment = comments
      .flat()
      .find((row) => row.user.login === "github-actions[bot]" && row.body.startsWith(marker))
    if (branch === undefined && !comment) return
    const sha = pr.head.sha
    const fixed = await fixedPreview(number, sha)
    const current = pull()
    if (!eligible(current, branch)) return
    if (current.head.sha !== sha) continue
    const status = [
      marker,
      "### Web PR preview",
      "",
      `Head [\`${sha}\`](https://github.com/${repository}/commit/${sha})`,
      fixed
        ? `Status **Ready** · [Open fixed deployment](${fixed})`
        : "Status **Awaiting approved preview upload**",
    ].join("\n")
    if (comment?.body.startsWith(status + "\n")) return
    const body = `${status}\n[Workflow run](${runUrl})`
    const result = comment
      ? api<Comment>(
          `repos/${repository}/issues/comments/${comment.id}`,
          "-X",
          "PATCH",
          "-f",
          `body=${body}`,
        )
      : api<Comment>(commentsPath, "-X", "POST", "-f", `body=${body}`)
    console.log(result.html_url)
    const updated = pull()
    if (!eligible(updated, branch) || updated.head.sha === sha) return
  }
  throw new Error("The PR head changed repeatedly while checking its preview.")
}

export async function reconcilePreviews(branch: string | undefined, runUrl: string, api = gh) {
  const pulls = api<Pull[][]>(
    `repos/${repository}/pulls`,
    "-X",
    "GET",
    "-f",
    "state=open",
    ...(branch === undefined ? [] : ["-f", `head=luster-finance:${branch}`]),
    "--paginate",
    "--slurp",
  )
  const failed: number[] = []
  for (const pr of pulls.flat()) {
    if (!eligible(pr, branch)) continue
    try {
      await updateComment(pr.number, branch, runUrl, api)
    } catch (error) {
      console.error(`Failed to update the preview comment for PR #${pr.number}.`, error)
      failed.push(pr.number)
    }
  }
  if (failed.length > 0) {
    throw new Error(`Preview comment updates failed for #${failed.join(", #")}.`)
  }
}

if (import.meta.main) {
  const scheduled = process.env.GITHUB_EVENT_NAME === "schedule"
  const branch = scheduled ? undefined : process.env.PR_HEAD_BRANCH
  const runUrl = process.env.RUN_URL
  if (
    (!scheduled && !branch) ||
    !runUrl ||
    !/^https:\/\/github\.com\/luster-finance\/web\/actions\/runs\/\d+$/.test(runUrl)
  ) {
    throw new Error("Expected a workflow run URL and a Web PR head branch for build events.")
  }
  await reconcilePreviews(branch, runUrl)
}
