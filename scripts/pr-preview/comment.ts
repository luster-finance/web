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

type Pull = { number: number; state: string; head: { sha: string; repo?: { full_name: string } } }
type Comment = { id: number; body: string; user: { login: string }; html_url: string }

async function updateComment(number: number, runUrl: string) {
  const pull = () => gh<Pull>(`repos/${repository}/pulls/${number}`)
  const eligible = (pr: Pull) =>
    pr.state === "open" && pr.head.repo?.full_name === repository && shaPattern.test(pr.head.sha)
  const commentsPath = `repos/${repository}/issues/${number}/comments`
  for (let attempt = 0; attempt < 3; attempt++) {
    const pr = pull()
    if (!eligible(pr)) return
    const sha = pr.head.sha
    const fixed = await fixedPreview(number, sha)
    const comments = gh<Comment[][]>(commentsPath, "--paginate", "--slurp")
    const comment = comments
      .flat()
      .find((row) => row.user.login === "github-actions[bot]" && row.body.startsWith(marker))
    const current = pull()
    if (!eligible(current)) return
    if (current.head.sha !== sha) continue
    const body = [
      marker,
      "### Web PR preview",
      "",
      `Head [\`${sha}\`](https://github.com/${repository}/commit/${sha})`,
      fixed
        ? `Status **Ready** · [Open fixed deployment](${fixed})`
        : "Status **Awaiting approved preview upload**",
      `[Workflow run](${runUrl})`,
    ].join("\n")
    if (comment?.body === body) return
    const result = comment
      ? gh<Comment>(
          `repos/${repository}/issues/comments/${comment.id}`,
          "-X",
          "PATCH",
          "-f",
          `body=${body}`,
        )
      : gh<Comment>(commentsPath, "-X", "POST", "-f", `body=${body}`)
    console.log(result.html_url)
    return
  }
  throw new Error("The PR head changed repeatedly while checking its preview.")
}

if (process.env.PR_HEAD_BRANCH !== undefined) {
  const branch = process.env.PR_HEAD_BRANCH
  const runUrl = process.env.RUN_URL
  if (
    !branch ||
    !runUrl ||
    !/^https:\/\/github\.com\/luster-finance\/web\/actions\/runs\/\d+$/.test(runUrl)
  ) {
    throw new Error("Expected a Web PR head branch and workflow run URL.")
  }
  const pulls = gh<Pull[][]>(
    `repos/${repository}/pulls`,
    "-X",
    "GET",
    "-f",
    "state=open",
    "-f",
    `head=luster-finance:${branch}`,
    "--paginate",
    "--slurp",
  )
  for (const pr of pulls.flat()) await updateComment(pr.number, runUrl)
}
