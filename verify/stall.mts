// LUS-151: adds and removes the Gacha video on a page without the app, with two Playwright versions in turn, and counts
// the times the page stops answering. Usage: node stall.ts <minutes> <origin> <modes> <name=module path>...
import { execFileSync } from "node:child_process"
import { createRequire } from "node:module"

const [minutes, origin, modeList, ...builds] = process.argv.slice(2)
const modes = modeList.split(",")
const until = Date.now() + Number(minutes) * 60_000
const swaps = 40
const wait = (ms: number) => new Promise<"late">((done) => setTimeout(() => done("late"), ms))
const within = (work: Promise<unknown>, ms: number) =>
  Promise.race([
    work.then(
      (value) => ({ value }),
      (error) => ({ error: String(error).split("\n")[0] }),
    ),
    wait(ms),
  ])

// Four videos at a time. `mode` says when each one leaves the page:
//   random  0-250 ms after `playing`        playing  inside its `playing` event
//   play    inside its `play` event         canplay  inside its `canplaythrough` event
//   pause   paused inside `play`, removed 50 ms later
//   vt      as random, with the swap in a View Transition, one video at a time
const swap = async (mode: string) => {
  const holder = document.getElementById("holder")!
  const one = () =>
    new Promise<string>((done) => {
      const video = document.createElement("video")
      Object.assign(video, {
        muted: true,
        loop: true,
        playsInline: true,
        autoplay: true,
        preload: "none",
      })
      const source = document.createElement("source")
      source.src = "/gacha/idle-loop-4x5.mp4"
      source.type = "video/mp4"
      const leave = async () => {
        if (mode === "vt")
          await document.startViewTransition(() => holder.replaceChildren()).updateCallbackDone
        else video.remove()
        done("left")
      }
      const later = (ms: number) => setTimeout(leave, ms)
      if (mode === "random" || mode === "vt")
        video.addEventListener("playing", () => later(Math.random() * 250), { once: true })
      if (mode === "playing") video.addEventListener("playing", leave, { once: true })
      if (mode === "play") video.addEventListener("play", leave, { once: true })
      if (mode === "canplay") video.addEventListener("canplaythrough", leave, { once: true })
      if (mode === "pause")
        video.addEventListener("play", () => (video.pause(), later(50)), { once: true })
      setTimeout(() => (video.remove(), done("late")), 5000)
      video.append(source)
      if (mode === "vt") void document.startViewTransition(() => holder.replaceChildren(video))
      else holder.append(video)
    })
  return Promise.all(Array.from({ length: mode === "vt" ? 1 : 4 }, one))
}

const stacks = () => {
  try {
    return execFileSync(
      "bash",
      [
        "-c",
        'for p in $(pgrep -x WPEWebProcess); do n=$(ps -o nlwp= -p "$p"); echo "== web process $p threads $n"; sudo timeout 60 gdb -p "$p" -batch -ex "set debuginfod enabled off" -ex "set pagination off" -ex "thread apply all bt 12" -ex "echo OUTER FRAMES\n" -ex "thread apply all bt -14" 2>&1 | grep -E "^(Thread|#|OUTER)" | sed -E "s/0x[0-9a-f]+ in //" | cut -c1-150 | head -900; done',
      ],
      { timeout: 200_000, maxBuffer: 1 << 26 },
    ).toString()
  } catch (error) {
    return "no stacks: " + String(error).split("\n")[0]
  }
}

const total: Record<string, Record<string, number>> = {}
let printed = 0
const launch = (path: string) => createRequire(path + "/")(path).webkit.launch()
while (Date.now() < until)
  for (const mode of modes)
    for (const build of builds) {
      const [name, path] = build.split("=")
      const count = (total[`${name} ${mode}`] ??= { videos: 0, late: 0, stalls: 0, ms: 0 })
      const browser = await launch(path)
      const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
      const page = await context.newPage()
      await page.route("**/bare", (route: { fulfill(answer: object): Promise<void> }) =>
        route.fulfill({
          contentType: "text/html",
          body: "<!doctype html><style>video{width:320px;height:400px;object-fit:cover}</style><div id=holder></div>",
        }),
      )
      await page.goto(origin + "/bare")
      const started = Date.now()
      for (let i = 0; i < swaps && Date.now() < until; i++) {
        const result = await within(page.evaluate(swap, mode), 20_000)
        if (result !== "late" && "value" in result) {
          const left = result.value as string[]
          count.videos += left.length
          count.late += left.filter((x) => x === "late").length
          continue
        }
        const answer = await within(
          page.evaluate(() => 1),
          5000,
        )
        count.stalls++
        console.log(
          "STALL " +
            JSON.stringify({
              name,
              mode,
              at: new Date().toISOString(),
              videos: count.videos,
              result,
              answer,
            }),
        )
        if (printed++ < 2 && answer === "late") console.log(stacks())
        break
      }
      count.ms += Date.now() - started
      await within(browser.close(), 10_000)
    }
console.log("TOTAL " + JSON.stringify(total))
process.exit(0)
