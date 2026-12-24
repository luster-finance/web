// Fails when the Worker of this checkout reads a var, secret or binding that a deploy would not give it.
// Reads names only, never values. Run it before uploading a version.
//   bun scripts/check-worker-names.ts [wrangler config]
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"

/** Every env access is typed by one of these files, relative to the repository root. */
const envTypes = ["worker/env.ts", "worker/cloudflare.d.ts", "worker/v3/types.ts"]
/** The Worker runs without these: analytics stays off. */
const optional = ["GA4_MEASUREMENT_ID", "GA4_FRAME_ORIGIN"]

export type WorkerConfig = { name: string; vars?: Record<string, unknown> }
export const readConfig = (path: string | URL) =>
  Bun.JSONC.parse(readFileSync(path, "utf8")) as WorkerConfig

const root = new URL("../", import.meta.url)
const namesRead = () =>
  envTypes.flatMap((file) =>
    Array.from(
      readFileSync(new URL(file, root), "utf8").matchAll(/^\s+([A-Z][A-Z\d_]+)\??:/gm),
      ([, name]) => name,
    ),
  )

/** Wrangler calls a binding's name `binding`, except rate limits, which use `name`. */
function bindingNames(value: unknown): string[] {
  if (!value || typeof value !== "object") return []
  const own = "binding" in value ? [String(value.binding)] : []
  return [...own, ...Object.values(value).flatMap(bindingNames)]
}

/** A deploy replaces the vars and bindings with those in the config, and keeps the secrets. */
export function missingNames(config: WorkerConfig, secrets: string[]) {
  const { vars = {}, ...rest } = config
  const limits = "ratelimits" in rest ? (rest.ratelimits as { name: string }[]) : []
  const available = new Set([
    ...Object.keys(vars),
    ...bindingNames(rest),
    ...limits.map(({ name }) => name),
    ...secrets,
  ])
  const absent = [...new Set(namesRead())].filter((name) => !available.has(name))
  return {
    required: absent.filter((name) => !optional.includes(name)),
    optional: absent.filter((name) => optional.includes(name)),
  }
}

if (import.meta.main) {
  const path = process.argv[2] ?? "wrangler.jsonc"
  const list =
    process.argv[3] === "--secret-names-stdin"
      ? readFileSync(0, "utf8")
      : execFileSync("bunx", ["wrangler", "secret", "list", "--config", path], {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "inherit"],
        })
  const secrets = (JSON.parse(list) as { name: string }[]).map(({ name }) => name)
  const { name } = readConfig(path)
  const missing = missingNames(readConfig(path), secrets)
  if (missing.optional.length) console.log(`Not set, optional: ${missing.optional.join(", ")}`)
  if (missing.required.length) {
    console.error(`${name} would lack: ${missing.required.join(", ")}`)
    process.exit(1)
  }
  console.log(`${name} has every name this version reads.`)
}
