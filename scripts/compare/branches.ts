import { spawnSync } from "node:child_process"

// Git hooks export GIT_DIR, which overrides -C and would point every command at the caller's repository.
export const gitEnv = { ...process.env }
for (const name in gitEnv) if (name.startsWith("GIT_")) delete gitEnv[name]

// GitHub serves the commits of forks and closed PRs by SHA from this repository too, so a successful
// fetch or checkout proves nothing. Fetch branch heads only and require an ancestor of one of them.
export function fetchBranches(repo: string, url: string) {
  const git = (...args: string[]) => {
    if (spawnSync("git", args, { stdio: "inherit", env: gitEnv }).status !== 0)
      throw new Error("リポジトリのブランチを取得できませんでした")
  }
  git("init", "--quiet", repo)
  git("-C", repo, "remote", "add", "origin", url)
  const heads = "+refs/heads/*:refs/remotes/origin/*"
  git("-C", repo, "fetch", "--quiet", "--no-tags", "--filter=blob:none", "origin", heads)
}

export function isOnBranch(repo: string, sha: string) {
  const { status, stdout } = spawnSync(
    "git",
    ["-C", repo, "for-each-ref", "--count=1", `--contains=${sha}`, "refs/remotes/origin/"],
    // A blobless clone would otherwise fetch an unknown commit from GitHub on demand.
    { encoding: "utf8", env: { ...gitEnv, GIT_NO_LAZY_FETCH: "1" } },
  )
  return status === 0 && stdout.trim() !== ""
}
