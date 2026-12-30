import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { guardChanges, type Version } from "../scripts/release/cloud"

const buyers = "11111111111111111111111111111112,11111111111111111111111111111113"
const measured = { GA4_MEASUREMENT_ID: "G-ABCDEFGHIJ", GA4_FRAME_ORIGIN: "https://frame.invalid" }
type Vars = Record<string, unknown>
let root: string
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "luster-release-guard-"))
  mkdirSync(join(root, "server"))
  // The migration check reads the history of a repository. This one has no migrations.
  const git = (...args: string[]) =>
    Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
      cwd: root,
      env: Object.fromEntries(
        Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
      ),
    })
  git("init", "-q")
  git("commit", "-q", "--allow-empty", "--no-verify", "-m", "fixture")
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

function guard(
  { live, archived = live, next }: { live: Vars; archived?: Vars; next: Vars },
  approvals: string[] = [],
) {
  const settings = (vars: Vars) =>
    JSON.stringify({
      name: "luster-testnet",
      main: "index.js",
      workers_dev: false,
      preview_urls: false,
      compatibility_date: "2026-01-01",
      vars,
    })
  writeFileSync(join(root, "server/wrangler.json"), settings(archived))
  writeFileSync(join(root, "next.json"), settings(next))
  const version = {
    resources: {
      bindings: Object.entries(live).map(([name, value]) =>
        typeof value === "string"
          ? { name, type: "plain_text", text: value }
          : { name, type: "json", json: value },
      ),
    },
  } as unknown as Version
  const previous = { dist: root, commit: "HEAD" }
  return guardChanges(version, [], previous, "HEAD", join(root, "next.json"), root, approvals).then(
    () => "",
    (error: Error) => error.message,
  )
}

test.each([
  ["testers only, next for everyone", { QUOTE_BUYERS: buyers }, { QUOTE_BUYERS: "*" }],
  [
    "a request ID rule on the live version alone",
    { QUOTE_BUYERS: "*", QUOTE_REQUEST_ID: "timed-only" },
    { QUOTE_BUYERS: "*" },
  ],
  [
    "a rent notice on the live version alone",
    { QUOTE_BUYERS: "*", DRAW_RENT_RETURN: "1" },
    { QUOTE_BUYERS: "*" },
  ],
  [
    "a JSON value",
    { QUOTE_BUYERS: "*", LIMITS: { a: 1 } },
    { QUOTE_BUYERS: "*", LIMITS: { a: 2 } },
  ],
  [
    "another measurement ID",
    { ...measured, QUOTE_BUYERS: "*" },
    { ...measured, QUOTE_BUYERS: "*", GA4_MEASUREMENT_ID: "G-0000000000" },
  ],
] as [string, Vars, Vars][])("%s needs approval by name", async (_name, live, next) => {
  const [changed] = Object.keys(live).filter((name) => !Bun.deepEquals(live[name], next[name]))
  const message = await guard({ live, next })
  expect(message).toContain(`承認が必要です vars:${changed}`)
  expect(message).not.toContain(buyers)
  expect(message).not.toContain("timed-only")
  expect(await guard({ live, next }, [`vars:${changed}`])).toBe("")
})

test.each([
  ["QUOTE_BUYERS", { QUOTE_BUYERS: buyers }],
  ["QUOTE_REQUEST_ID", { QUOTE_BUYERS: "*", QUOTE_REQUEST_ID: "timed-only" }],
  ["DRAW_RENT_RETURN", { QUOTE_BUYERS: "*", DRAW_RENT_RETURN: "1" }],
] as [string, Vars][])("a bridge that would lose the live %s never runs", async (name, live) => {
  const archived = { QUOTE_BUYERS: "*" }
  for (const approvals of [[], [`vars:${name}`]])
    for (const next of [archived, live]) {
      const message = await guard({ live, archived, next }, approvals)
      expect(message).toContain("承認しても公開できません")
      expect(message).toContain(name)
      expect(message).not.toContain(buyers)
    }
})

test("the same values and the first measurement settings need no approval", async () => {
  const live = { QUOTE_BUYERS: buyers, QUOTE_REQUEST_ID: "timed-only" }
  expect(await guard({ live, next: live })).toBe("")
  expect(await guard({ live, next: { ...live, ...measured } })).toBe("")
  expect(
    await guard({ live: { ...live, ...measured }, archived: live, next: { ...live, ...measured } }),
  ).toBe("")
})
