import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"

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
  signal?: AbortSignal
  lockDescriptor?: number
  queue?: { marker: string; timeout: number }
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
  { cwd, timeout = 30_000, input, env, queue, lockDescriptor, signal: abort }: CommandOptions = {},
): Promise<string> {
  if (abort?.aborted) return Promise.reject(new ReleaseError("シグナルを受けて中断しました。"))
  return new Promise((resolve, reject) => {
    const child = spawn(args[0], args.slice(1), {
      cwd,
      env: { ...process.env, ...quietEnv, ...env },
      detached: true,
      stdio: [
        input === undefined ? "ignore" : "pipe",
        "pipe",
        "pipe",
        ...(lockDescriptor === undefined ? [] : [lockDescriptor]),
      ],
    })
    const output: Buffer[] = []
    let bytes = 0
    let stopped = false
    let killTimer: ReturnType<typeof setTimeout> | undefined
    let drainTimer: ReturnType<typeof setTimeout> | undefined
    const signal = (value: NodeJS.Signals) => {
      try {
        if (child.pid) process.kill(-child.pid, value)
      } catch {
        // An already exited process has no group to clean up.
      }
    }
    const stop = () => {
      if (stopped) return
      stopped = true
      signal("SIGTERM")
      killTimer = setTimeout(() => {
        signal("SIGKILL")
        drainTimer = setTimeout(() => {
          child.stdin?.destroy()
          child.stdout?.destroy()
          child.stderr?.destroy()
          child.unref()
          finish(null)
        }, 250)
      }, 10_000)
    }
    abort?.addEventListener("abort", stop, { once: true })
    let started = !queue
    let timer = setTimeout(stop, queue?.timeout ?? timeout)
    child.stdout?.on("data", (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > 16 * 1024 * 1024) {
        stop()
        return
      }
      output.push(chunk)
      if (!started && !stopped && queue && Buffer.concat(output).includes(queue.marker + "\n")) {
        started = true
        clearTimeout(timer)
        timer = setTimeout(stop, timeout)
      }
    })
    child.stderr?.resume()
    child.stdin?.on("error", () => {})
    child.stdin?.end(input)
    const cleanup = () => {
      abort?.removeEventListener("abort", stop)
      clearTimeout(timer)
      clearTimeout(killTimer)
      clearTimeout(drainTimer)
    }
    const finish = (code: number | null) => {
      cleanup()
      if (abort?.aborted) reject(new ReleaseError("シグナルを受けて中断しました。"))
      else if (stopped || code !== 0)
        reject(
          new ReleaseError(
            `${label}が失敗しました (${stopped ? (started ? "実行時間の上限" : "順番待ちの上限") : (code ?? "中断")})。`,
          ),
        )
      else resolve(Buffer.concat(output).toString())
    }
    child.once("error", () => {
      cleanup()
      reject(new ReleaseError(`${label}を起動できません。`))
    })
    child.once("close", finish)
  })
}

export function heavyCommand(label: string, args: string[], options: CommandOptions = {}) {
  const wrapper = process.env.LUSTER_RELEASE_HEAVY
  if (!wrapper) return command(label, args, options)
  const marker = `LUSTER_HEAVY_STARTED_${randomUUID()}`
  return command(
    label,
    [wrapper, "/bin/sh", "-c", `printf "%s\\n" "$0"; exec "$@"`, marker, ...args],
    {
      ...options,
      queue: { marker, timeout: 60 * 60_000 },
    },
  )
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
