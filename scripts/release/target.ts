import {
  command,
  fullSHA,
  parseJSON,
  ReleaseError,
  repository,
  requireCheck,
  targetBranch,
} from "./process"

type Run = {
  id: number
  run_attempt: number
  head_sha: string
  event: string
  head_branch: string
  status: string
  conclusion: string | null
  created_at: string
}
type Pull = {
  number: number
  merge_commit_sha: string | null
  merged_at: string | null
  updated_at: string
  base: { ref: string }
}
export type Target = { sha: string; ciRun: number; mergedAt: string | null; published: number[] }
export type Selection = {
  head: string
  target?: Target
  /** Pull requests on the branch that stay unpublished after the target, or without one. */
  unpublished: number[]
  /** Newer commits that did not qualify, newest first. */
  skipped: string[]
}

const url = `https://github.com/${repository}`

async function retry<T>(read: () => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await read()
    } catch {
      await Bun.sleep(2_000)
    }
  }
  return read()
}

const gh = <T>(path: string) =>
  retry(async () =>
    parseJSON<T>(
      "GitHub",
      await command("GitHubの情報取得", ["gh", "api", `repos/${repository}/${path}`]),
    ),
  )

async function fetchHead() {
  const ref = `refs/heads/${targetBranch}`
  const reply = await retry(() =>
    command("対象ブランチの先頭取得", ["git", "ls-remote", "--exit-code", "--refs", url, ref]),
  )
  const [sha, name] = reply.trimEnd().split("\t")
  requireCheck(fullSHA.test(sha) && name === ref, "対象ブランチの先頭を読み取れません。")
  await retry(() =>
    command("対象ブランチの履歴取得", ["git", "fetch", "--no-tags", url, ref], {
      timeout: 120_000,
    }),
  )
  return sha
}

const isAncestor = (commit: string, head: string) =>
  command("履歴の照合", ["git", "merge-base", "--is-ancestor", commit, head]).then(
    () => true,
    () => false,
  )

/** Commits that `to` contains and `from` does not, newest first. */
const commitsBetween = async (from: string, to: string, ...options: string[]) =>
  (
    await command("履歴の読み取り", [
      "git",
      "rev-list",
      "--topo-order",
      ...options,
      `${from}..${to}`,
    ])
  )
    .split("\n")
    .filter(Boolean)

/** Every later push and merge on the branch happened after this. */
const committedAt = async (sha: string) =>
  Date.parse(await command("commitの日時の読み取り", ["git", "show", "-s", "--format=%cI", sha]))

const labels: Record<string, string> = {
  cancelled: "取り消し",
  failure: "失敗",
  timed_out: "時間切れ",
}

/** Finds the newest commit whose own push run of check.yml and its check job succeeded. */
async function newestPassing(commits: string[], since: number) {
  const runs = new Map<string, Run>()
  for (let page = 1; page <= 10; page++) {
    const { workflow_runs: listed } = await gh<{ workflow_runs: Run[] }>(
      `actions/workflows/check.yml/runs?event=push&branch=${encodeURIComponent(targetBranch)}&per_page=100&page=${page}`,
    )
    for (const run of listed) {
      if (run.event !== "push" || run.head_branch !== targetBranch) continue
      // GitHub lists the latest run first.
      if (!runs.has(run.head_sha)) runs.set(run.head_sha, run)
    }
    if (listed.length < 100 || Date.parse(listed.at(-1)!.created_at) < since) break
  }
  const skipped: string[] = []
  for (const sha of commits) {
    const run = runs.get(sha)
    const skip = (reason: string) => skipped.push(`${sha.slice(0, 8)} ${reason}`)
    if (!run) {
      // Commits that a merge brought in were never pushed to the branch on their own.
      if (sha === commits[0]) skip("runなし")
    } else if (run.status !== "completed") skip("実行中")
    else if (run.conclusion !== "success") skip(labels[run.conclusion ?? ""] ?? "合格以外")
    else {
      const { jobs } = await gh<{
        jobs: { id: number; name: string; status: string; conclusion: string | null }[]
      }>(`actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`)
      const check = jobs.filter(({ name }) => name === "check").sort((a, b) => b.id - a.id)[0]
      if (check?.status === "completed" && check.conclusion === "success")
        return { sha, ciRun: run.id, skipped }
      skip("checkジョブが合格以外")
    }
  }
  return { skipped }
}

/** Merged pull requests whose merge commit is one of `commits`. */
async function mergedPulls(commits: string[], since: number) {
  const wanted = new Set(commits)
  const found = new Map<string, Pull>()
  if (!wanted.size) return found
  for (let page = 1; page <= 10; page++) {
    const pulls = await gh<Pull[]>(
      `pulls?state=closed&base=${encodeURIComponent(targetBranch)}&sort=updated&direction=desc&per_page=100&page=${page}`,
    )
    for (const pull of pulls)
      if (pull.merged_at && pull.base.ref === targetBranch && wanted.has(pull.merge_commit_sha!))
        found.set(pull.merge_commit_sha!, pull)
    // A merged pull request is never last updated before its merge.
    if (pulls.length < 100 || Date.parse(pulls.at(-1)!.updated_at) < since) break
  }
  return found
}

const numbers = (commits: string[], pulls: Map<string, Pull>) =>
  commits.flatMap((sha) => pulls.get(sha)?.number ?? []).sort((a, b) => a - b)

/** Selects what to publish over the live commit. Newer means later in the branch's history. */
export async function selectTarget(live: string): Promise<Selection> {
  const head = await fetchHead()
  requireCheck(
    await isAncestor(live, head),
    "公開中のcommitが対象ブランチの履歴に含まれることを確認できません。",
  )
  const commits = await commitsBetween(live, head)
  if (!commits.length) return { head, unpublished: [], skipped: [] }
  const since = await committedAt(live)
  // Only a descendant of the live commit can replace it. The other commits came in through a merge.
  const descendants = await commitsBetween(live, head, "--ancestry-path")
  const { sha, ciRun, skipped } = await newestPassing(descendants, since)
  const pulls = await mergedPulls(commits, since)
  if (!sha) return { head, unpublished: numbers(commits, pulls), skipped }
  const published = new Set(await commitsBetween(live, sha))
  return {
    head,
    skipped,
    target: {
      sha,
      ciRun,
      mergedAt: pulls.get(sha)?.merged_at ?? null,
      published: numbers([...published], pulls),
    },
    unpublished: numbers(
      commits.filter((commit) => !published.has(commit)),
      pulls,
    ),
  }
}

/** Confirms that the branch still contains `sha`, and rereads what stays unpublished after it. */
export async function confirmTarget(sha: string) {
  const head = await fetchHead()
  if (!(await isAncestor(sha, head)))
    throw new ReleaseError("選んだコミットが対象ブランチの履歴にありません。")
  const later = await commitsBetween(sha, head)
  return numbers(later, await mergedPulls(later, await committedAt(sha)))
}
