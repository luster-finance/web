import { afterEach, expect, spyOn, test } from "bun:test"

import { fixedPreview, reconcilePreviews } from "../scripts/pr-preview/comment"

const head = "a".repeat(40)
const previous = "b".repeat(40)
const version = "14f4ba80-54c1-44c7-a923-5ca9035515a0"

afterEach(() => {
  spyOn(globalThis, "fetch").mockRestore()
})

test("a PR with a newer head never links the old alias deployment", async () => {
  const fetch = spyOn(globalThis, "fetch").mockResolvedValueOnce(
    Response.json({ sha: previous, version }),
  )
  expect(await fixedPreview(41, head)).toBeUndefined()
  expect(fetch).toHaveBeenCalledTimes(1)
})

test("a fixed URL is announced only after the immutable endpoint identifies the same head", async () => {
  spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ sha: head, version }))
    .mockResolvedValueOnce(Response.json({ sha: previous, version }))
    .mockResolvedValueOnce(Response.json({ sha: head, version }))
    .mockResolvedValueOnce(Response.json({ sha: head, version }))
  expect(await fixedPreview(41, head)).toBeUndefined()
  expect(await fixedPreview(41, head)).toBe(
    "https://14f4ba80-luster-web-pr-preview.yamadaasuma.workers.dev",
  )
})

test("a failed PR update still refreshes later comments and fails the reconciliation", async () => {
  const repo = "luster-finance/web"
  const pulls = `repos/${repo}/pulls`
  const first = { number: 41, state: "open", head: { sha: head, repo: { full_name: repo } } }
  const second = { ...first, number: 42 }
  const comment = {
    id: 123,
    body: [
      "<!-- luster-web-pr-preview -->",
      `Head ${previous}`,
      "Status **Ready** · [Open fixed deployment](https://old.example)",
    ].join("\n"),
    user: { login: "github-actions[bot]" },
    html_url: `https://github.com/${repo}/pull/42#issuecomment-123`,
  }
  function api<T>(path: string, ...args: string[]): T {
    if (path === pulls) return [[first, second]] as T
    if (path === `${pulls}/41`) throw new Error("PR API unavailable")
    if (path === `${pulls}/42`) return second as T
    if (path === `repos/${repo}/issues/42/comments` && args[0] === "--paginate") {
      return [[comment]] as T
    }
    if (path === `repos/${repo}/issues/comments/123` && args[1] === "PATCH" && args[3]) {
      comment.body = args[3].slice("body=".length)
      return comment as T
    }
    throw new Error(`Unexpected GitHub request: ${path} ${args.join(" ")}`)
  }
  spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ sha: previous, version }))

  const result = reconcilePreviews(undefined, `https://github.com/${repo}/actions/runs/1`, api)
  const error: unknown = await result.catch((error: unknown) => error)

  expect(comment.body).toContain(head)
  expect(comment.body).toContain("**Awaiting approved preview upload**")
  expect(comment.body).not.toContain(previous)
  expect(comment.body).not.toContain("Open fixed deployment")
  expect(error).toBeInstanceOf(Error)
  expect(String(error)).toContain("#41")
})

test.each(["main", "release/testnet"])(
  "the comment for %s follows the PR head through a conflict and a delayed build",
  async (base) => {
    const repo = "luster-finance/web"
    const pulls = `repos/${repo}/pulls`
    const comments = `repos/${repo}/issues/41/comments`
    const commentPath = `repos/${repo}/issues/comments/123`
    const branch = "test/preview"
    const run = (id: number) => `https://github.com/${repo}/actions/runs/${id}`
    const firstFixed = "https://14f4ba80-luster-web-pr-preview.yamadaasuma.workers.dev"
    const currentVersion = "06cc428e-1e10-4707-a28c-0009229265ce"
    const currentFixed = "https://06cc428e-luster-web-pr-preview.yamadaasuma.workers.dev"
    const latest = "c".repeat(40)
    const comment = {
      id: 123,
      body: "<!-- luster-web-pr-preview -->",
      user: { login: "github-actions[bot]" },
      html_url: `https://github.com/${repo}/pull/41#issuecomment-123`,
    }
    const pr = {
      number: 41,
      state: "open",
      mergeable: true,
      base: { ref: base },
      head: { ref: branch, sha: previous, repo: { full_name: repo } },
    }
    function api<T>(path: string, ...args: string[]): T {
      if (path === pulls) return [[pr]] as T
      if (path === `${pulls}/41`) return pr as T
      if (path === comments && args[0] === "--paginate") return [[comment]] as T
      if (path === commentPath && args[1] === "PATCH" && args[3]?.startsWith("body=")) {
        comment.body = args[3].slice("body=".length)
        return comment as T
      }
      throw new Error(`Unexpected GitHub request: ${path} ${args.join(" ")}`)
    }
    let metadata = { sha: previous, version }
    spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(async () => Response.json(metadata), {
        preconnect: globalThis.fetch.preconnect,
      }),
    )

    await reconcilePreviews(branch, run(1), api)
    expect(comment.body).toContain("**Ready**")
    expect(comment.body).toContain(firstFixed)

    pr.mergeable = false
    pr.head.sha = head
    await reconcilePreviews(undefined, run(2), api)
    expect(comment.body).toContain(head)
    expect(comment.body).toContain("**Awaiting approved preview upload**")
    expect(comment.body).not.toContain(previous)
    expect(comment.body).not.toContain(firstFixed)

    pr.head.sha = latest
    metadata = { sha: head, version }
    await reconcilePreviews(branch, run(1), api)
    expect(comment.body).toContain(latest)
    expect(comment.body).not.toContain(head)
    expect(comment.body).not.toContain("Open fixed deployment")

    pr.mergeable = true
    metadata = { sha: latest, version: currentVersion }
    await reconcilePreviews(branch, run(3), api)
    expect(comment.body).toContain(latest)
    expect(comment.body).toContain("**Ready**")
    expect(comment.body).toContain(currentFixed)

    const ready = comment.body
    await reconcilePreviews(branch, run(1), api)
    await reconcilePreviews(undefined, run(4), api)
    expect(comment.body).toBe(ready)
  },
)
