import { expect, test } from "bun:test"
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

// Replaces sudo, node and the package tools. The real script and the real timeout command run.
async function install(node: string, browsers: string[], limit = 1) {
  const dir = mkdtempSync(join(tmpdir(), "install-playwright-"))
  const calls = join(dir, "calls")
  const mirrors = join(dir, "mirrors")
  const tool = (name: string, body: string) => {
    writeFileSync(join(dir, name), `#!/usr/bin/env bash\n${body}\n`)
    chmodSync(join(dir, name), 0o755)
  }
  writeFileSync(calls, "")
  writeFileSync(
    mirrors,
    "http://near.example/ubuntu/\tpriority:1\nhttps://main.example/ubuntu/\tpriority:2\n",
  )
  tool(
    "sudo",
    'if [[ $1 == sed ]]; then tail -n +2 "$4" > "$4.new" && mv "$4.new" "$4"; else exec "$@"; fi',
  )
  tool("node", `shift; echo "$*" >> "${calls}"; count=$(grep -c install-deps "${calls}")\n${node}`)
  tool("google-chrome", "")
  tool("apt-get", "")
  tool("dpkg", "")
  try {
    const started = Date.now()
    const child = Bun.spawn([process.execPath, "scripts/install-playwright.ts", ...browsers], {
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        INSTALL_LIMIT_SECONDS: String(limit),
        PACKAGES_DIR: join(dir, "packages"),
        APT_MIRRORS_FILE: mirrors,
      },
      stdout: "pipe",
      stderr: "pipe",
    })
    const [code, output] = await Promise.all([child.exited, child.stdout.text()])
    return {
      code,
      output,
      seconds: (Date.now() - started) / 1000,
      calls: readFileSync(calls, "utf8").trim().split("\n"),
      mirrors: readFileSync(mirrors, "utf8"),
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test("a stalled install is cut off and succeeds on the next attempt from another mirror", async () => {
  const result = await install("[[ $count == 1 ]] && sleep 60; exit 0", ["chromium", "webkit"])
  expect(result.code).toBe(0)
  expect(result.seconds).toBeLessThan(15)
  expect(result.calls).toEqual([
    "install-deps chromium webkit",
    "install-deps chromium webkit",
    "install chromium webkit",
  ])
  expect(result.output).toContain("attempt 1 of 3 passed 1 seconds")
  expect(result.mirrors).toBe("https://main.example/ubuntu/\tpriority:2\n")
}, 30_000)

test("an install that always stalls fails after three attempts with a clear message", async () => {
  const result = await install("sleep 60", ["webkit"])
  expect(result.code).toBe(1)
  expect(result.seconds).toBeLessThan(20)
  expect(result.calls).toEqual(Array(3).fill("install-deps webkit"))
  expect(result.output).toContain("::error::The browsers could not be installed in 3 attempts.")
  expect(result.mirrors).toContain("main.example")
}, 30_000)

test("Chrome comes from the runner image", async () => {
  const result = await install("exit 0", ["chrome", "webkit"], 30)
  expect(result.code).toBe(0)
  expect(result.calls).toEqual(["install-deps chrome webkit", "install webkit"])
})

test("every E2E job names the browsers it installs", async () => {
  const workflow = Bun.YAML.parse(await Bun.file(".github/workflows/check.yml").text()) as {
    jobs: { e2e: { strategy: { matrix: { include: { name: string; browsers?: string }[] } } } }
  }
  const missing = workflow.jobs.e2e.strategy.matrix.include.filter(
    ({ browsers }) => !/^(chrome|chromium|webkit)( (chromium|webkit))*$/.test(browsers ?? ""),
  )
  expect(missing.map(({ name }) => name)).toEqual([])
})
