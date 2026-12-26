import { execFile } from "node:child_process"
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs"

import type { Page } from "@playwright/test"

// Notes what WebKit's processes do when a page stops answering. Linux only.
const dir = process.env.STALL_DIR ?? "/tmp/stall"
const sudo = process.getuid?.() !== 0
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const read = (path: string) => {
  try {
    return readFileSync(path, "utf8")
  } catch {
    return ""
  }
}
const run = (command: string, args: string[], timeout: number) =>
  new Promise<string>((resolve) =>
    execFile(
      sudo ? "sudo" : command,
      sudo ? ["-n", command, ...args] : args,
      { timeout, maxBuffer: 64e6 },
      (error, out, err) =>
        resolve(
          out +
            (error ? `\n(${command}: ${String(error).slice(0, 200)} ${err.slice(0, 300)})` : ""),
        ),
    ),
  )

export interface Thread {
  tid: string
  name: string
  state: string
  ticks: number
  wait: string
}
const thread = (pid: string, tid: string): Thread | undefined => {
  const stat = read(`/proc/${pid}/task/${tid}/stat`)
  if (!stat) return
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
  return {
    tid,
    name: read(`/proc/${pid}/task/${tid}/comm`).trim(),
    state: fields[0]!,
    ticks: Number(fields[11]) + Number(fields[12]),
    wait: read(`/proc/${pid}/task/${tid}/wchan`),
  }
}
const kinds =
  /^(WPEWebProcess|WebKitWebProcess|WPENetworkProcess|WebKitNetworkProcess|WPEGPUProcess|MiniBrowser)$/
export const processes = () =>
  readdirSync("/proc")
    .filter((pid) => /^\d+$/.test(pid))
    .map((pid) => ({ pid, kind: read(`/proc/${pid}/cmdline`).split("\0")[0]!.split("/").at(-1)! }))
    .filter(({ kind }) => kinds.test(kind))

const answers = (page: Page, ms: number) =>
  Promise.race([page.evaluate(() => true).catch(() => true), sleep(ms).then(() => false)])

export type Verdict = "loop" | "wait" | "mixed"
export interface Main {
  pid: string
  kind: string
  verdict: Verdict
  cpu: number[]
  states: string[]
  stacks: string
}

/** CPU use, state and callers of the main thread of every WebKit process, then all threads of the web processes. */
export async function record(label: string) {
  mkdirSync(dir, { recursive: true })
  const found = processes()
  const looks: { at: number; threads: Map<string, Thread> }[] = []
  for (let i = 0; i < 4; i++) {
    if (i) await sleep(1500)
    looks.push({
      at: performance.now(),
      threads: new Map(
        found.flatMap(({ pid }) => {
          const main = thread(pid, pid)
          return main ? [[pid, main] as const] : []
        }),
      ),
    })
  }
  const mains: Main[] = []
  for (const { pid, kind } of found) {
    // One that ended meanwhile belonged to a page that was being closed.
    if (!looks.every(({ threads }) => threads.has(pid))) continue
    // The kernel counts 100 ticks a second.
    const cpu = looks
      .slice(1)
      .map(({ at, threads }, i) =>
        Math.round(
          (((threads.get(pid)?.ticks ?? 0) - (looks[i]!.threads.get(pid)?.ticks ?? 0)) /
            (at - looks[i]!.at)) *
            1000,
        ),
      )
    const states = looks.map(({ threads }) => {
      const t = threads.get(pid)
      return t ? `${t.state} ${t.wait}` : "gone"
    })
    const stacks = await run("perl", ["e2e/stall/stack.pl", pid, "10"], 15_000)
    mains.push({
      pid,
      kind,
      verdict: cpu.every((c) => c >= 80) ? "loop" : cpu.every((c) => c <= 10) ? "wait" : "mixed",
      cpu,
      states,
      stacks,
    })
  }
  const lines = mains.map(
    (m) =>
      `STALL ${label} ${m.kind} ${m.pid} ${m.verdict} cpu%=${m.cpu.join("/")} states=${m.states.join(",")}\n${m.stacks
        .trim()
        .split("\n")
        .map((l) => "  " + l.slice(0, 3000))
        .join("\n")}`,
  )
  let all = lines.join("\n") + "\n"
  for (const { pid, kind } of found.filter(({ kind }) => /WebProcess/.test(kind))) {
    const threads = (
      existsSync(`/proc/${pid}/task`) ? readdirSync(`/proc/${pid}/task`) : []
    ).flatMap((tid) => thread(pid, tid) ?? [])
    all +=
      `\n# threads of ${kind} ${pid}\n` +
      threads.map((t) => `${t.tid} ${t.name} ${t.state} ${t.ticks} ${t.wait}`).join("\n") +
      "\n"
    if (existsSync("/usr/bin/gdb"))
      all += await run(
        "gdb",
        [
          "-p",
          pid,
          "-batch",
          "-nx",
          "-ex",
          "set pagination off",
          "-ex",
          "set print frame-arguments none",
          "-ex",
          "thread apply all bt 60",
        ],
        60_000,
      )
  }
  writeFileSync(`${dir}/${label.replace(/[^a-z0-9]+/gi, "-").slice(0, 80)}-${Date.now()}.txt`, all)
  console.log(lines.join("\n"))
  return mains
}

/** After `after` ms, asks the page every 2 s. The first answer that takes longer than `limit` is recorded, once. */
export function watch(page: Page, label: string, after = 15_000, limit = 10_000) {
  let over = false
  const done = (async () => {
    for (let waited = 0; waited < after && !over; waited += 250) await sleep(250)
    while (!over && !page.isClosed()) {
      if (!(await answers(page, limit)) && !over) {
        const mains = await record(label)
        const back = await answers(page, 3000)
        const line = `STALL ${label} ${back ? "answers again" : "still silent"} after the record`
        console.log(line)
        if (!back) appendFileSync(`${dir}/caught`, line + "\n")
        return { mains, back }
      }
      for (let i = 0; i < 8 && !over; i++) await sleep(250)
    }
  })()
  return { done, stop: () => ((over = true), done) }
}
