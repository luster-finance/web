import { expect, setDefaultTimeout, test } from "bun:test"
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

setDefaultTimeout(60_000)

const runnerMirrors =
  "http://azure.archive.ubuntu.com/ubuntu/\tpriority:1\nhttps://archive.ubuntu.com/ubuntu/\tpriority:2\nhttps://security.ubuntu.com/ubuntu/\tpriority:3\n"

// Replaces sudo, node and the package tools. The real script and the real timeout command run.
async function install(node: string, browsers: string[], limit = 1, mirrorList = runnerMirrors) {
  const dir = mkdtempSync(join(tmpdir(), "install-playwright-"))
  const calls = join(dir, "calls")
  const mirrors = join(dir, "mirrors")
  const owned = join(dir, "owned")
  const tool = (name: string, body: string) => {
    writeFileSync(join(dir, name), `#!/usr/bin/env bash\n${body}\n`)
    chmodSync(join(dir, name), 0o755)
  }
  writeFileSync(calls, "")
  writeFileSync(owned, "")
  writeFileSync(mirrors, mirrorList)
  tool(
    "sudo",
    `case $1 in
sed) tail -n +2 "$4" > "$4.new" && mv "$4.new" "$4" ;;
install) echo "$*" >> "${owned}" ;;
*) exec "$@" ;;
esac`,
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
      owned: readFileSync(owned, "utf8").replaceAll(dir, ""),
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test("a stalled install is cut off and succeeds on the next attempt from another mirror", async () => {
  const result = await install("[[ $count == 1 ]] && sleep 60; exit 0", ["chromium", "webkit"], 5)
  expect(result.code).toBe(0)
  expect(result.seconds).toBeLessThan(40)
  expect(result.calls).toEqual([
    "install-deps chromium webkit",
    "install-deps chromium webkit",
    "install chromium webkit",
  ])
  expect(result.output).toContain("attempt 1 of 3 passed 5 seconds")
  expect(result.mirrors).toBe(runnerMirrors.slice(runnerMirrors.indexOf("\n") + 1))
})

test("the main archive stays when only the security archive follows it", async () => {
  const mirrors =
    "https://archive.ubuntu.com/ubuntu/\tpriority:1\nhttps://security.ubuntu.com/ubuntu/\tpriority:2\n"
  const result = await install("[[ $count == 1 ]] && exit 1; exit 0", ["webkit"], 30, mirrors)
  expect(result.code).toBe(0)
  expect(result.output).toContain("attempt 1 of 3 exited with 1")
  expect(result.mirrors).toBe(mirrors)
})

test("an install that always stalls fails after three attempts with a clear message", async () => {
  const result = await install("sleep 60", ["webkit"])
  expect(result.code).toBe(1)
  expect(result.seconds).toBeLessThan(40)
  // Counted from the output: a busy machine can reach the limit before the command starts.
  expect(result.output.match(/attempt \d of 3 passed 1 seconds/g)).toEqual(
    [1, 2, 3].map((attempt) => `attempt ${attempt} of 3 passed 1 seconds`),
  )
  expect(result.output).toContain("::error::The browsers could not be installed in 3 attempts.")
  expect(result.mirrors).toContain("https://archive.ubuntu.com/")
})

test("Chrome comes from the runner image", async () => {
  const result = await install("exit 0", ["chrome", "webkit"], 30)
  expect(result.code).toBe(0)
  expect(result.calls).toEqual(["install-deps chrome webkit", "install webkit"])
})

test("apt's download user owns the directory for partial packages", async () => {
  const result = await install("exit 0", ["webkit"], 30)
  expect(result.owned).toBe("install -d -o _apt -g root -m 700 /packages/partial\n")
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

test("jobs that differ only by Chrome share one cache", async () => {
  const action = Bun.YAML.parse(await Bun.file(".github/actions/playwright/action.yml").text()) as {
    runs: { steps: { id?: string; run?: string }[] }
  }
  const script = action.runs.steps.find(({ id }) => id === "versions")!.run!
  const dir = mkdtempSync(join(tmpdir(), "playwright-key-"))
  writeFileSync(join(dir, "bunx"), "#!/usr/bin/env bash\necho Version 1.2.3\n", { mode: 0o755 })
  const key = (browsers: string) => {
    const output = join(dir, "output")
    writeFileSync(output, "")
    const { exitCode } = Bun.spawnSync(["bash", "-eo", "pipefail", "-c", script], {
      env: {
        PATH: `${dir}:${process.env.PATH}`,
        BROWSERS: browsers,
        ImageOS: "ubuntu26",
        ImageVersion: "1",
        GITHUB_OUTPUT: output,
      },
    })
    expect(exitCode).toBe(0)
    return readFileSync(output, "utf8")
  }
  try {
    const shared = ["chromium", "webkit", "chromium webkit"]
    for (const browsers of shared) expect(key(`chrome ${browsers}`)).toBe(key(browsers))
    expect(new Set(shared.map(key)).size).toBe(3)
    expect(key("chromium webkit")).toContain("-1.2.3-chromium+webkit-\n")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
