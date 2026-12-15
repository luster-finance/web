import { afterEach, expect, spyOn, test } from "bun:test"

import { fixedPreview } from "../scripts/pr-preview/comment"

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
