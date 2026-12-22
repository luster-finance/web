// Confirms which build a public address serves before and after a recording, without a browser.
//
//   bun e2e/verify-deployment.ts <url> <label> --version <id> --sha <full sha> [--deployment <id>] [--at start|end]
//
// Reads the Worker's deployment and version with Wrangler (read-only, the Worker named in wrangler.jsonc), fetches
// the page, and appends what it found to shots/lus-143/<label>/version-check.txt. Exits 1 when the deployment is
// not that one version at 100 %, when the version's tag and message do not carry the commit, or when the page's
// assets changed since the entry before.
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { appendFile, mkdir, readFile } from "node:fs/promises"

const args = process.argv.slice(2)
const flag = (name: string) => {
  const at = args.indexOf(name)
  return at < 0 ? undefined : args.splice(at, 2)[1]
}
const version = flag("--version")
const sha = flag("--sha")
const deployment = flag("--deployment")
const at = flag("--at") ?? "check"
const [url = "", label = ""] = args
if (!url || !label || !version || !sha) {
  console.error(
    "usage: verify-deployment.ts <url> <label> --version <id> --sha <full sha> [--deployment <id>] [--at start|end]",
  )
  process.exit(2)
}

function wrangler(...command: string[]): Record<string, unknown> {
  const result = spawnSync("bunx", ["wrangler", ...command, "--json"], {
    encoding: "utf8",
    timeout: 60_000,
  })
  const text = result.stdout
  const start = text.indexOf("{")
  if (result.status !== 0 || start < 0)
    throw new Error(`wrangler ${command.join(" ")} failed: ${(result.stderr || text).slice(-300)}`)
  return JSON.parse(text.slice(start))
}

const failures: string[] = []
const status = wrangler("deployments", "status") as {
  id: string
  created_on: string
  versions: { version_id: string; percentage: number }[]
}
const serving = status.versions
  .map((entry) => `${entry.version_id} ${entry.percentage}%`)
  .join(", ")
if (status.versions.length !== 1 || status.versions[0]?.percentage !== 100)
  failures.push("the deployment is not one version at 100%")
if (status.versions[0]?.version_id !== version) failures.push("another version is deployed")
if (deployment && status.id !== deployment) failures.push("another deployment is live")

const viewed = wrangler("versions", "view", version) as {
  number?: number
  annotations?: Record<string, string>
}
const tag = viewed.annotations?.["workers/tag"] ?? ""
const message = viewed.annotations?.["workers/message"] ?? ""
if (!tag.includes(sha) && !message.includes(sha))
  failures.push("neither the version's tag nor its message carries the full commit")

const response = await fetch(url, { redirect: "manual" })
const html = await response.text()
const assets = [...new Set(html.match(/\/_next\/static\/[^"']+\.(?:js|css)/g) ?? [])].sort()
const assetHash = createHash("sha256").update(assets.join("\n")).digest("hex").slice(0, 16)
if (response.status !== 200) failures.push(`the page answered ${response.status}`)

const file = `shots/lus-143/${label}/version-check.txt`
await mkdir(`shots/lus-143/${label}`, { recursive: true })
const before = existsSync(file) ? await readFile(file, "utf8") : ""
const earlier = before.match(/assets [0-9a-f]{16}/g)?.at(-1)
if (earlier && earlier !== `assets ${assetHash}`)
  failures.push(`the page's assets changed since the entry before (${earlier})`)

const lines = [
  `${at} ${new Date().toString().slice(0, 24)} ${url}`,
  `  deployment ${status.id} (${status.created_on}): ${serving}`,
  `  version ${version} v${viewed.number ?? "?"} tag "${tag}" message "${message}"`,
  `  expected version ${version}, commit ${sha}${deployment ? `, deployment ${deployment}` : ""}`,
  `  page ${response.status}, ${assets.length} assets ${assetHash}`,
  `  result: ${failures.length ? "MISMATCH: " + failures.join("; ") : "match"}`,
]
await appendFile(file, lines.join("\n") + "\n")
console.log(lines.join("\n"))
process.exit(failures.length ? 1 : 0)
