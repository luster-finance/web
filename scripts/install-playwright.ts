// Install Playwright browsers and their system packages on a GitHub Ubuntu runner.
// A slow package mirror can hold the install for over 20 minutes, so each attempt has a time limit.
// Packages an attempt has already downloaded stay in PACKAGES_DIR for the next one.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const attempts = 3
const limit = Number(process.env.INSTALL_LIMIT_SECONDS ?? 180)
const packages = process.env.PACKAGES_DIR ?? "/var/tmp/playwright-packages"
const mirrors = process.env.APT_MIRRORS_FILE ?? "/etc/apt/apt-mirrors.txt"
const playwright = [Bun.which("node")!, "node_modules/playwright/cli.js"]

const browsers = process.argv.slice(2)
if (!browsers.length) throw new Error("Usage: bun scripts/install-playwright.ts <browser>...")

// The runner image includes Chrome. Installing it again only replaces it with a newer patch version.
const missingChrome = browsers.includes("chrome") && !Bun.which("google-chrome")
const downloads = browsers.filter((name) => name !== "chrome")

const aptConfig = join(tmpdir(), "playwright-apt.conf")
writeFileSync(
  aptConfig,
  `Dir::Cache::archives "${packages}/";
APT::Keep-Downloaded-Packages "true";
Acquire::http::Timeout "20";
DPkg::Lock::Timeout "30";
Dpkg::Use-Pty "0";
`,
)

async function run(command: string[]) {
  return Bun.spawn(command, { stdio: ["ignore", "inherit", "inherit"] }).exited
}

// Only root can stop apt, so timeout runs as root too. It stops the whole process group.
const asRoot = (seconds: number, command: string[]) =>
  run([
    ...["sudo", "timeout", "--kill-after=10", String(seconds)],
    ...["env", `APT_CONFIG=${aptConfig}`, "DEBIAN_FRONTEND=noninteractive", ...command],
  ])

async function install() {
  const end = Date.now() + limit * 1000
  const left = () => Math.max(1, Math.ceil((end - Date.now()) / 1000))
  let code = await asRoot(left(), [...playwright, "install-deps", ...browsers])
  if (!code && missingChrome) code = await asRoot(left(), [...playwright, "install", "chrome"])
  if (code || !downloads.length) return code
  return run([
    ...["timeout", "--kill-after=10", String(left())],
    ...[...playwright, "install", ...downloads],
  ])
}

// The runner lists its nearest mirror first, then the main Ubuntu archive. The security archive
// alone cannot provide every package, so the first line stays unless a general archive follows it.
const generalArchive = /^https?:\/\/([^/\s]+\.)?archive\.ubuntu\.com\//
async function leaveFirstMirror() {
  let list: string[]
  try {
    list = readFileSync(mirrors, "utf8").trim().split("\n")
  } catch {
    return
  }
  if (!list.slice(1).some((line) => generalArchive.test(line))) return
  console.log(`Leaving package mirror ${list[0]!.split(/\s/)[0]}`)
  await run(["sudo", "sed", "-i", "1d", mirrors])
}

mkdirSync(packages, { recursive: true })
// apt downloads as the _apt user, which must own this directory.
await run([
  ...["sudo", "install", "-d", "-o", "_apt", "-g", "root", "-m", "700"],
  join(packages, "partial"),
])
for (let attempt = 1; attempt <= attempts; attempt++) {
  const code = await install()
  if (!code) {
    // Keep only current packages, readable by the cache step.
    await asRoot(60, ["apt-get", "autoclean"])
    await run(["sudo", "rm", "-rf", join(packages, "partial"), join(packages, "lock")])
    process.exit(0)
  }
  const reason = code === 124 || code === 137 ? `passed ${limit} seconds` : `exited with ${code}`
  console.log(`::warning::Browser install attempt ${attempt} of ${attempts} ${reason}.`)
  if (attempt < attempts) {
    if (attempt === 1) await leaveFirstMirror()
    await asRoot(60, ["dpkg", "--configure", "-a"])
  }
}
console.log(`::error::The browsers could not be installed in ${attempts} attempts. No test ran.`)
process.exit(1)
