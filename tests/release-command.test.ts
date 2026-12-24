import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const sha = "a".repeat(40)
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
const script = new URL("../release", import.meta.url).pathname
const fake = new URL("./fixtures/release-cli.ts", import.meta.url).pathname
const roots: string[] = []
const running = new Set<ReturnType<typeof Bun.spawn>>()
const releaseWait = 15_000
afterEach(async () => {
  await Promise.all(
    [...running].map(async (child) => {
      child.kill("SIGTERM")
      await Promise.race([child.exited, Bun.sleep(1_000)])
      if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL")
      await child.exited
    }),
  )
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "luster-release-test-"))
  roots.push(root)
  const store = join(root, "store")
  const source = join(root, "source")
  const bin = join(root, "bin")
  mkdirSync(store)
  mkdirSync(bin)
  mkdirSync(join(source, "server"), { recursive: true })
  mkdirSync(join(source, "client/_next/static/chunks"), { recursive: true })
  const files = {
    "server/index.js": "export default {}",
    "server/wrangler.json": JSON.stringify({
      name: "luster-testnet",
      main: "index.js",
      assets: { directory: "../client", binding: "ASSETS" },
      workers_dev: false,
      preview_urls: false,
      no_bundle: true,
      compatibility_date: "2026-01-01",
      vars: { QUOTE_BUYERS: "*" },
      routes: [{ pattern: "testnet.luster.finance", custom_domain: true }],
    }),
    "client/_next/static/chunks/oldchunk.js": "old",
  }
  for (const [name, content] of Object.entries(files)) writeFileSync(join(source, name), content)
  const table = join(root, "sums")
  writeFileSync(
    table,
    Object.entries(files)
      .map(([name, content]) => `${Bun.SHA256.hash(content, "hex")}  ${name}\n`)
      .join(""),
  )
  writeFileSync(
    join(root, "cloud.json"),
    JSON.stringify({ live: id(1), latest: 1, polls: 0, refs: 0 }),
  )
  writeFileSync(join(root, "events"), "")
  writeFileSync(join(root, "head"), sha)
  for (const cli of ["bun", "gh", "git", "wrangler", "ssh"]) {
    writeFileSync(
      join(bin, cli),
      `#!/bin/sh\nexec "${process.execPath}" "${fake}" "${cli}" "$@"\n`,
      { mode: 0o755 },
    )
  }
  function start(scenario: string, ...args: string[]) {
    const child = Bun.spawn([process.execPath, "run", script, ...args], {
      cwd: root,
      env: {
        ...process.env,
        PATH: bin,
        FAKE_ROOT: root,
        FAKE_SCENARIO: scenario,
        LUSTER_RELEASE_STORE: store,
        LUSTER_RELEASE_OBSERVERS: JSON.stringify([{ name: "test", colo: "TST" }]),
        LUSTER_RELEASE_HEAVY: "",
        LUSTER_RELEASE_CI_WAIT_SECONDS: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    })
    running.add(child)
    void child.exited.then(() => running.delete(child))
    const result = Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]).then(([code, out, err]) => ({ code, out, err }))
    return { child, result }
  }
  function run(scenario: string, ...args: string[]) {
    return start(scenario, ...args).result
  }
  return {
    run,
    start,
    source,
    table,
    store,
    head: (target: string) => writeFileSync(join(root, "head"), target),
    resume: () => writeFileSync(join(root, "continue"), ""),
    live: () => JSON.parse(readFileSync(join(root, "cloud.json"), "utf8")).live,
    events: () => readFileSync(join(root, "events"), "utf8").trim().split("\n").filter(Boolean),
  }
}

async function prepared() {
  const f = fixture()
  expect(await f.run("", "--import", id(1), "c".repeat(40), f.source, f.table)).toMatchObject({
    code: 0,
  })
  return f
}

const cases = [
  ["success", 0, 3, [2, 3]],
  ["ci-wait", 0, 3, [2, 3]],
  ["ci-timeout", 9, 1, []],
  ["ci-fail", 9, 1, []],
  ["ci-job-fail", 9, 1, []],
  ["ci-cancel", 9, 1, []],
  ["ci-missing", 9, 1, []],
  ["ci-pr", 9, 1, []],
  ["bridge-fails", 10, 1, [2, 1]],
  ["next-fails", 10, 1, [2, 3, 1]],
  ["pages-fail", 10, 1, [2, 3, 1]],
  ["signal", 10, 1, [2, 1]],
  ["restore-fails", 11, 2, [2, 1]],
  ["foreign", 11, 9, [2]],
  ["not-ancestor", 9, 1, []],
  ["head-moved", 12, 1, []],
  ["local-fails", 9, 1, []],
] as const

for (const [scenario, code, end, moves] of cases) {
  test(`release: ${scenario}`, async () => {
    const f = await prepared()
    const result = await f.run(scenario, sha)
    expect(result).toMatchObject({ code })
    expect(f.live()).toBe(id(end))
    const writes = f.events().filter((row) => !row.startsWith("check "))
    const uploads = writes.filter((row) => row.startsWith("upload "))
    if (moves.length || scenario === "local-fails") {
      expect(uploads.map((row) => row.split("-").at(-1))).toEqual(["bridge", "next", "stop"])
      expect(new Set(uploads.map((row) => row.slice(0, row.lastIndexOf("-")))).size).toBe(1)
      expect(writes.slice(0, 4)).toEqual(["maps", ...uploads])
    }
    if ((scenario.startsWith("ci-") && scenario !== "ci-wait") || scenario === "not-ancestor")
      expect(writes).toEqual([])
    expect(writes.filter((row) => row.startsWith("deploy "))).toEqual(
      moves.map((n) => `deploy ${id(n)}`),
    )
    if (code === 11) expect(result.err).toContain(`${id(end)}@100%`)
  }, 20_000)
}

test("restore recovers after a killed switch and blocks another release meanwhile", async () => {
  const f = await prepared()
  expect((await f.run("crash", sha)).code).toBe(137)
  expect(f.live()).toBe(id(2))
  expect((await f.run("", sha)).code).toBe(9)
  expect(f.live()).toBe(id(2))
  expect(await f.run("", "--hold", "--reason", "fixture", "--by", "test")).toMatchObject({
    code: 9,
  })
  expect(await f.run("", "--restore")).toMatchObject({ code: 10 })
  expect(f.live()).toBe(id(1))
  expect(f.events().filter((row) => row.startsWith("deploy "))).toEqual([
    `deploy ${id(2)}`,
    `deploy ${id(1)}`,
  ])
  expect(f.events()).toContain("check restored-edge")
  expect(f.events()).toContain("check restored-pages")
})

test("dry run verifies the local built artifacts with no remote writes", async () => {
  const f = await prepared()
  expect(await f.run("", "--dry-run", sha)).toMatchObject({ code: 0 })
  expect(f.events()).toEqual(["check observers", "check local"])
  expect(f.live()).toBe(id(1))
  expect(readdirSync(join(f.store, "runs"))).toHaveLength(1)
})

async function eventually(condition: () => boolean) {
  const deadline = performance.now() + releaseWait
  while (performance.now() < deadline) {
    if (condition()) return
    await Bun.sleep(20)
  }
  expect(condition()).toBe(true)
}

const written = (f: Awaited<ReturnType<typeof prepared>>) =>
  f.events().filter((row) => !row.startsWith("check "))

async function putHold(f: Awaited<ReturnType<typeof prepared>>) {
  const result = await f.run("", "--hold", "--reason", "検証", "--by", "試験")
  expect(result.code).toBe(0)
  return result.out.split(" ")[0]
}

test("no SHA means the latest head, and simultaneous invocations publish it once", async () => {
  const f = await prepared()
  const first = f.start("pause-bridge")
  await eventually(() => f.events().includes("check bridge"))
  const second = f.start("")
  expect(await Promise.race([second.result, Bun.sleep(300)])).toBeUndefined()
  f.resume()
  expect(await first.result).toMatchObject({ code: 0 })
  expect(await second.result).toMatchObject({ code: 0, out: expect.stringContaining("公開済み") })
  expect(f.live()).toBe(id(3))
  expect(written(f).filter((row) => row.startsWith("deploy "))).toEqual([
    `deploy ${id(2)}`,
    `deploy ${id(3)}`,
  ])
  const before = written(f)
  expect(await f.run("", sha)).toMatchObject({ code: 0 })
  expect(written(f)).toEqual(before)
}, 25_000)

test("an explicit obsolete commit stops before writing", async () => {
  const f = await prepared()
  expect(await f.run("", "b".repeat(40))).toMatchObject({ code: 12 })
  expect(written(f)).toEqual([])
  expect(f.live()).toBe(id(1))
})

test("all holds must be removed before publishing the newest head", async () => {
  const f = await prepared()
  const first = await putHold(f)
  const second = await putHold(f)
  const release = f.start("", sha)
  const waiting = join(f.store, "waiting.json")
  await eventually(() => {
    try {
      return !!readFileSync(waiting)
    } catch {
      return false
    }
  })
  expect(written(f)).toEqual([])
  expect((await f.run("", "--unhold", first)).code).toBe(0)
  f.head("b".repeat(40))
  expect(await Promise.race([release.result, Bun.sleep(500)])).toBeUndefined()
  expect(written(f)).toEqual([])
  expect((await f.run("", "--unhold", second)).code).toBe(0)
  expect(await release.result).toMatchObject({ code: 0 })
  expect(
    written(f)
      .filter((row) => row.startsWith("upload "))
      .every((row) => row.includes("b".repeat(12))),
  ).toBe(true)
  expect(f.live()).toBe(id(3))
}, 25_000)

test("a hold added while verifying locally prevents any allocation change", async () => {
  const f = await prepared()
  const release = f.start("pause-local", sha)
  await eventually(() => f.events().includes("check local"))
  const hold = await putHold(f)
  const before = written(f)
  f.resume()
  expect(await Promise.race([release.result, Bun.sleep(550)])).toBeUndefined()
  expect(written(f)).toEqual(before)
  expect(f.live()).toBe(id(1))
  expect((await f.run("", "--unhold", hold)).code).toBe(0)
  expect(await release.result).toMatchObject({ code: 0 })
  expect(f.live()).toBe(id(3))
}, 25_000)

test("a hold cannot succeed during switching or production checks", async () => {
  const f = await prepared()
  const release = f.start("pause-bridge", sha)
  await eventually(() => f.events().includes("check bridge"))
  const hold = f.start("", "--hold", "--reason", "検証", "--by", "試験")
  expect(await Promise.race([hold.result, Bun.sleep(400)])).toBeUndefined()
  expect(f.live()).toBe(id(2))
  f.resume()
  expect(await hold.result).toMatchObject({ code: 0 })
  expect(f.live()).toBe(id(3))
  expect(f.events()).toContain("check production")
  expect(await release.result).toMatchObject({ code: 0 })
}, 25_000)

test("restore is allowed with a persisted hold", async () => {
  const f = await prepared()
  expect((await f.run("crash", sha)).code).toBe(137)
  const id = "00000000-0000-4000-8000-000000000000"
  writeFileSync(
    join(f.store, "holds.json"),
    JSON.stringify({
      revision: id,
      entries: [{ id, reason: "検証", by: "試験", createdAt: new Date().toISOString() }],
    }),
  )
  expect(await f.run("", "--restore")).toMatchObject({ code: 10 })
  expect(f.live()).toBe("00000000-0000-4000-8000-000000000001")
  expect(written(f).slice(-1)).toEqual(["deploy 00000000-0000-4000-8000-000000000001"])
})

test("unhold reports a release left waiting after the process was killed", async () => {
  const f = await prepared()
  const hold = await putHold(f)
  const release = f.start("", sha)
  await eventually(() => {
    try {
      return !!readFileSync(join(f.store, "waiting.json"))
    } catch {
      return false
    }
  })
  release.child.kill("SIGKILL")
  expect(await release.result).toMatchObject({ code: 137 })
  expect(await f.run("", "--unhold", hold)).toMatchObject({
    code: 0,
    out: expect.stringContaining("bun run release"),
  })
  expect(written(f)).toEqual([])
})
