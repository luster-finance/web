import { execFileSync } from "node:child_process"

import { devices, test, webkit, type Page } from "@playwright/test"

// The Gacha video without the app: a bare page adds and removes it, with and without a View Transition around the swap.
// The modes take turns, 40 swaps each, in one browser per worker, as the test runner reuses its browser. A stall prints the
// page process's stacks; only this worker's stalled process has its browser closed afterwards.
const modes = ["play+vt", "play", "none+vt"] as const
const minutes = 25
const limit = 15_000

type Answer<T> = { value: T } | { failed: string }
const within = <T>(work: Promise<T>, ms: number): Promise<Answer<T>> =>
  Promise.race([
    work.then(
      (value) => ({ value }),
      (error: unknown) => ({ failed: String(error).split("\n")[0] }),
    ),
    new Promise<Answer<T>>((resolve) =>
      setTimeout(() => resolve({ failed: `no answer in ${ms} ms` }), ms),
    ),
  ])

// The Linux build's page process is WPEWebProcess. Prints each thread's state, whether it uses CPU over 2 s, and its stack.
const threads = () => {
  try {
    return execFileSync(
      "bash",
      [
        "-c",
        `for p in $(pgrep -x WPEWebProcess); do
          echo "== web process $p"
          ps -L -p "$p" -o tid,stat,time,wchan:24,comm
          sleep 2
          echo "-- 2 s later"
          ps -L -p "$p" -o tid,stat,time,comm | sort -k3 | tail -4
          sudo timeout 60 gdb -p "$p" -batch -ex "set debuginfod enabled off" -ex "set pagination off" -ex "thread apply all bt 30" 2>&1 | grep -E "^(Thread|#)" | cut -c1-240 | head -600
        done`,
      ],
      { timeout: 240_000, maxBuffer: 1 << 26 },
    ).toString()
  } catch (error) {
    return "no thread list: " + String(error).split("\n")[0]
  }
}

const swap = (page: Page, mode: string) =>
  page.evaluate(async (mode) => {
    const holder = document.getElementById("holder")!
    const animated = mode.endsWith("+vt")
    const replace = async (...nodes: Node[]) => {
      if (animated)
        await document.startViewTransition(() => holder.replaceChildren(...nodes))
          .updateCallbackDone
      else holder.replaceChildren(...nodes)
    }
    const picture = document.createElement("div")
    picture.className = "picture"
    let ready = Promise.resolve("none")
    if (!mode.startsWith("none")) {
      const play = mode.startsWith("play")
      const video = document.createElement("video")
      Object.assign(video, { muted: true, loop: true, playsInline: true, autoplay: play })
      video.preload = play ? "none" : "auto"
      const source = document.createElement("source")
      source.src = "/gacha/idle-loop-4x5.mp4"
      source.type = "video/mp4"
      ready = new Promise<string>((resolve) => {
        video.addEventListener(play ? "playing" : "loadeddata", () => resolve("ready"))
        source.addEventListener("error", () => resolve("error"))
        setTimeout(() => resolve("late"), 3000)
      })
      video.append(source)
      picture.append(video)
    }
    await replace(picture)
    const state = await ready
    await new Promise((resolve) => setTimeout(resolve, Math.random() * 250))
    await replace()
    return state
  }, mode)

const bare = `<!doctype html><style>
.picture { width: 320px; height: 400px; background: #222 }
video { width: 100%; height: 100%; object-fit: cover }
::view-transition-group(*) { animation-duration: 0.2s }
</style><div id="holder"></div>`

test("LUS-151 bare video", async ({ baseURL }, info) => {
  test.setTimeout((minutes + 10) * 60_000)
  const until = Date.now() + minutes * 60_000
  const total: Record<string, Record<string, number>> = {}
  let browser = await webkit.launch()
  const { defaultBrowserType: _, ...phone } = devices["iPhone 14"]
  while (Date.now() < until)
    for (const mode of modes) {
      const count = (total[mode] ??= { swaps: 0, stalls: 0 })
      const context = await browser.newContext(phone)
      const page = await context.newPage()
      const events: string[] = []
      const note = (text: string) =>
        events.push(`${new Date().toISOString().slice(11, 23)} ${text}`)
      page.on("crash", () => note("PAGE CRASH"))
      page.on("response", (response) => {
        if (response.url().endsWith(".mp4"))
          note(`${response.status()} range=${response.request().headers()["range"] ?? "none"}`)
      })
      page.on("requestfailed", (request) => note(`failed ${request.failure()?.errorText}`))
      if (mode.startsWith("block")) await page.route("**/*.mp4", (route) => route.abort())
      await page.route("**/bare", (route) =>
        route.fulfill({ contentType: "text/html", body: bare }),
      )
      const opened = await within(page.goto(baseURL + "/bare"), limit)
      let failed = "failed" in opened ? opened.failed : ""
      let swaps = 0
      while (!failed && swaps < 40) {
        const result = await within(swap(page, mode), limit)
        if ("failed" in result) failed = result.failed
        else {
          swaps++
          count.swaps++
          count[result.value] = (count[result.value] ?? 0) + 1
        }
      }
      if (failed) {
        count.stalls++
        const record = {
          mode,
          worker: info.parallelIndex,
          at: new Date().toISOString(),
          swaps,
          total: count.swaps,
          failed,
          evaluate: await within(
            page.evaluate(() => 1),
            5000,
          ),
          server: await within(
            fetch(baseURL + "/api/pay/config").then((response) => response.status),
            5000,
          ),
          events: events.slice(-6),
        }
        console.log("STALL " + JSON.stringify(record))
        console.log(threads())
      }
      const closed = await within(context.close(), 10_000)
      if (failed || "failed" in closed) {
        console.log("CLOSE " + JSON.stringify(closed))
        await within(browser.close(), 10_000)
        browser = await webkit.launch()
      }
    }
  console.log("TOTAL " + JSON.stringify({ worker: info.parallelIndex, total }))
  await within(browser.close(), 10_000)
})
