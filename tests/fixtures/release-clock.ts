// Preloaded into the release process: its deadlines and pauses pass FAKE_CLOCK times faster.
const speed = Number(process.env.FAKE_CLOCK)
const now = performance.now.bind(performance)
const { sleep } = Bun
performance.now = () => now() * speed
Bun.sleep = (duration) => sleep(Number(duration) / speed)

const scenario = process.env.FAKE_SCENARIO
const stringify = JSON.stringify
let savedNext = false
JSON.stringify = (...args: unknown[]) => {
  const value = args[0] as { result?: string; nextWriteStartedAt?: string } | undefined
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
