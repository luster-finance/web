import { spawn } from "node:child_process"

export const worker = "luster-testnet"
export const origin = "https://testnet.luster.finance"
export const repository = "luster-finance/web"
export const targetBranch = "release/testnet-v3-8857e596"
export const fullSHA = /^[a-f0-9]{40}$/
export const versionID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
export const stages = ["bridge", "next", "stop"] as const
export type Stage = (typeof stages)[number]

export class ReleaseError extends Error {}

type CommandOptions = {
  cwd?: string
  timeout?: number
  input?: string
  env?: Record<string, string | undefined>
}

export const quietEnv = {
  WRANGLER_SEND_METRICS: "false",
  WRANGLER_WRITE_LOGS: "false",
  GIT_TERMINAL_PROMPT: "0",
}

/** Separate process groups keep terminal signals from interrupting a deployment or its recovery. */
export function command(
  label: string,
  args: string[],
  { cwd, timeout = 30_000, input, env }: CommandOptions = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(args[0], args.slice(1), {
      cwd,
      env: { ...process.env, ...quietEnv, ...env },
      detached: true,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    })
    const output: Buffer[] = []
    let bytes = 0
    let exceeded = false
    let killTimer: ReturnType<typeof setTimeout> | undefined
    const signal = (value: NodeJS.Signals) => {
      try {
        if (child.pid) process.kill(-child.pid, value)
      } catch {
        // An already exited process has no group to clean up.
      }
    }
    const stop = () => {
      if (exceeded) return
      exceeded = true
      signal("SIGTERM")
      killTimer = setTimeout(() => signal("SIGKILL"), 10_000)
    }
    const timer = setTimeout(stop, timeout)
    child.stdout?.on("data", (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes <= 16 * 1024 * 1024) output.push(chunk)
      else stop()
    })
    child.stderr?.resume()
    child.stdin?.on("error", () => {})
    child.stdin?.end(input)
    child.once("error", () => {
      clearTimeout(timer)
      clearTimeout(killTimer)
      reject(new ReleaseError(`${label}を起動できません。`))
    })
    child.once("close", (code) => {
      clearTimeout(timer)
      clearTimeout(killTimer)
      if (exceeded || code !== 0)
        reject(
          new ReleaseError(
            `${label}が失敗しました (${exceeded ? "制限超過" : (code ?? "中断")})。`,
          ),
        )
      else resolve(Buffer.concat(output).toString())
    })
  })
}

export function parseJSON<T>(label: string, value: string): T {
  try {
    return JSON.parse(value) as T
  } catch {
    throw new ReleaseError(`${label}のJSONを読み取れません。`)
  }
}

export function requireCheck(value: unknown, failure: string): asserts value {
  if (!value) throw new ReleaseError(failure)
}
