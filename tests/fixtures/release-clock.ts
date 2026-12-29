import { appendFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

// Preloaded into the release process: its deadlines and pauses pass FAKE_CLOCK times faster.
const speed = Number(process.env.FAKE_CLOCK)
const now = performance.now.bind(performance)
const { sleep } = Bun
performance.now = () => now() * speed
Bun.sleep = (duration) => sleep(Number(duration) / speed)

const scenario = process.env.FAKE_SCENARIO
if (scenario === "promotion-child-stalls") {
  // The real deployment child inherits this preload rather than replacing Wrangler.
  process.env.BUN_OPTIONS = `--preload ${fileURLToPath(import.meta.url)}`
  if (process.argv[1]?.endsWith("/deployment-child.ts") && process.argv[2]) {
    appendFileSync(join(process.env.FAKE_ROOT!, "events"), "deployment child waited\n")
    Bun.sleepSync(1_400)
  }
}
const stringify = JSON.stringify
let savedNext = false
JSON.stringify = (...args: unknown[]) => {
  const value = args[0] as { result?: string; nextWriteStartedAt?: string } | undefined
  if (scenario === "interrupt-recovery-handoff" && value?.result === "recovering")
    process.kill(process.pid, "SIGKILL")
  if (scenario === "recovery-save-fails" && value?.result === "recovering")
    throw Error("Injected recovery journal failure")
  if (
    !savedNext &&
    value?.result === "switching" &&
    value.nextWriteStartedAt &&
    ["next-save-fails", "promotion-save-stalls"].includes(scenario ?? "")
  ) {
    savedNext = true
    if (scenario === "next-save-fails") throw Error("Injected write journal failure")
    Bun.sleepSync(1_400)
  }
  return Reflect.apply(stringify, JSON, args) as string
}
