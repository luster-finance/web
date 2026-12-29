import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

export const worker = "luster-testnet"
export const origin = "https://testnet.luster.finance"
export const repository = "luster-finance/web"
export const targetBranch = "main"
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
  beforeSpawn?: () => void
  /** The queued command creates `started` when its turn comes. */
  queue?: { started: string; timeout: number }
  /** Runs when a wrapper gives the command its turn, or at once without a wrapper. */
  onStart?: () => void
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
  {
    cwd,
    timeout = 30_000,
    input,
    env,
    queue,
    lockDescriptor,
    signal: abort,
    beforeSpawn,
    onStart,
  }: CommandOptions = {},
): Promise<string> {
  if (abort?.aborted) return Promise.reject(new ReleaseError("シグナルを受けて中断しました。"))
  const parent = process.env
  const inheritedEnv = queue
    ? {
        PATH: parent.PATH,
        HOME: parent.HOME,
        TMPDIR: parent.TMPDIR,
        USER: parent.USER,
        LOGNAME: parent.LOGNAME,
        LANG: parent.LANG,
        LC_ALL: parent.LC_ALL,
        LC_CTYPE: parent.LC_CTYPE,
        NODE_ENV: parent.NODE_ENV,
        XDG_CACHE_HOME: parent.XDG_CACHE_HOME,
        PLAYWRIGHT_BROWSERS_PATH: parent.PLAYWRIGHT_BROWSERS_PATH,
        LUSTER_HEAVY_CLASS: parent.LUSTER_HEAVY_CLASS,
        LUSTER_HEAVY_LOCK: parent.LUSTER_HEAVY_LOCK,
        LUSTER_HEAVY_QUEUE: parent.LUSTER_HEAVY_QUEUE,
        LUSTER_HEAVY_RESOURCE: parent.LUSTER_HEAVY_RESOURCE,
        LUSTER_HEAVY_ROOM: parent.LUSTER_HEAVY_ROOM,
        LUSTER_HEAVY_TIMEOUT: parent.LUSTER_HEAVY_TIMEOUT,
        LOCAL_JOB_QUEUE_ACTIVE: parent.LOCAL_JOB_QUEUE_ACTIVE,
        LOCAL_JOB_QUEUE_STATE: parent.LOCAL_JOB_QUEUE_STATE,
      }
    : parent
  return new Promise((resolve, reject) => {
    const options = {
      cwd,
      env: { ...inheritedEnv, ...quietEnv, ...env },
      detached: true,
      stdio: [
        input === undefined ? "ignore" : "pipe",
        "pipe",
        "pipe",
        ...(lockDescriptor === undefined ? [] : [lockDescriptor]),
      ] as Array<"ignore" | "pipe" | number>,
    }
    beforeSpawn?.()
    const child = spawn(args[0], args.slice(1), options)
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
      killTimer = setTimeout(
        () => {
          signal("SIGKILL")
          drainTimer = setTimeout(() => {
            child.stdin?.destroy()
            child.stdout?.destroy()
            child.stderr?.destroy()
            child.unref()
            finish(null)
          }, 250)
          // A queue wrapper needs longer to cancel its job.
        },
        queue ? 30_000 : 10_000,
      )
    }
    abort?.addEventListener("abort", stop, { once: true })
    let started = !queue
    let timer = setTimeout(stop, queue?.timeout ?? timeout)
    const poll =
      queue &&
      setInterval(() => {
        if (stopped || !existsSync(queue.started)) return
        started = true
        onStart?.()
        clearInterval(poll)
        clearTimeout(timer)
        timer = setTimeout(stop, timeout)
      }, 100)
    child.stdout?.on("data", (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > 16 * 1024 * 1024) {
        stop()
        return
      }
      output.push(chunk)
    })
    child.stderr?.resume()
    child.stdin?.on("error", () => {})
    child.stdin?.end(input)
    const cleanup = () => {
      abort?.removeEventListener("abort", stop)
      clearInterval(poll)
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

export async function heavyCommand(label: string, args: string[], options: CommandOptions = {}) {
  const wrapper = process.env.LUSTER_RELEASE_HEAVY
  if (!wrapper) {
    options.onStart?.()
    return command(label, args, options)
  }
  // A wrapper may hold back the output until the end, so a file reports the start.
  // Removing its folder also keeps an abandoned job from starting later.
  const turn = mkdtempSync(join(tmpdir(), "luster-release-turn-"))
  const started = join(turn, "started")
  try {
    return await command(
      label,
      [wrapper, "/bin/sh", "-c", `: > "$0" && exec "$@"`, started, ...args],
      { ...options, queue: { started, timeout: 60 * 60_000 } },
    )
  } finally {
    rmSync(turn, { recursive: true, force: true })
  }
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
