import { execFileSync } from "node:child_process"

import { devices, expect, test, webkit, type Page } from "@playwright/test"

// Goes back and forth between Market and Gacha and records every time the page stops answering. The modes take turns,
// 20 returns each: play (as shipped), block (the request is aborted) and load (loaded, never played).
const modes = ["play", "block", "load"] as const
type Mode = (typeof modes)[number]
const minutes = 14
const perPage = 20
const limit = 15_000

const within = <T>(work: Promise<T>, ms: number) =>
  Promise.race([
    work.then(
      () => "answered",
      (error: unknown) => "error: " + String(error).split("\n")[0],
    ),
    new Promise<string>((resolve) => setTimeout(() => resolve(`no answer in ${ms} ms`), ms)),
  ])

const shell = (script: string) => {
  try {
    return execFileSync("bash", ["-c", script]).toString().trim()
  } catch (error) {
    return "failed: " + String(error).split("\n")[0]
  }
}
// Every process of one browser inherits its mark, so its web process can be told from the other workers'.
const processes = (mark: string) =>
  shell(
    `for f in $(grep -lz "LUS_MARK=${mark}$" /proc/[0-9]*/environ 2>/dev/null); do p=\${f#/proc/}; p=\${p%/environ}; echo "$p $(cat /proc/$p/comm) $(awk '/^State/{print $2}' /proc/$p/status) $(ps -o pcpu=,etimes= -p $p)"; done | grep -v bash`,
  )
let opened = 0

async function openPage(origin: string, mode: Mode, worker: number) {
  const mark = `${worker}-${++opened}`
  const browser = await webkit.launch({ env: { ...process.env, LUS_MARK: mark } as never })
  const { defaultBrowserType: _, ...phone } = devices["iPhone 14"]
  const page = await (await browser.newContext(phone)).newPage()
  page.setDefaultTimeout(limit)
  const events: string[] = []
  const note = (text: string) => events.push(`${new Date().toISOString().slice(11, 23)} ${text}`)
  page.on("crash", () => note("PAGE CRASH"))
  browser.on("disconnected", () => note("BROWSER DISCONNECTED"))
  const isVideo = (url: string) => url.endsWith(".mp4")
  page.on("request", (request) => {
    if (isVideo(request.url())) note(`request range=${request.headers()["range"] ?? "none"}`)
  })
  page.on("response", (response) => {
    if (isVideo(response.url()))
      note(`response ${response.status()} ${response.headers()["content-range"] ?? "no range"}`)
  })
  page.on("requestfinished", (request) => isVideo(request.url()) && note("finished"))
  page.on("requestfailed", (request) => {
    if (isVideo(request.url())) note(`failed ${request.failure()?.errorText}`)
  })
  if (mode === "block") await page.route("**/*.mp4", (route) => route.abort())
  if (mode === "load")
    await page.addInitScript(() => {
      new MutationObserver(() => {
        for (const video of document.querySelectorAll<HTMLVideoElement>("video[autoplay]")) {
          video.removeAttribute("autoplay")
          video.pause()
          video.preload = "auto"
        }
      }).observe(document, { childList: true, subtree: true })
    })
  await page.goto(origin + "/?lang=en")
  await expect(page.locator(".account .sign-in")).toBeEnabled({ timeout: limit })
  return { browser, page, events, mark, before: processes(mark) }
}

async function press(page: Page, path: string, title: string) {
  await page.locator(`#main-navigation a[data-locale-path="${path}"]`).tap()
  await expect(page.locator("#content h1:visible")).toHaveText(title, { timeout: limit })
}

test("LUS-151 return to Gacha", async ({ baseURL }, info) => {
  test.setTimeout((minutes + 5) * 60_000)
  const until = Date.now() + minutes * 60_000
  const total = { play: [0, 0], block: [0, 0], load: [0, 0] }
  while (Date.now() < until)
    for (const mode of modes) {
      const state = await openPage(baseURL!, mode, info.parallelIndex)
      let step = ""
      try {
        for (let i = 0; i < perPage; i++) {
          step = "press Market"
          await press(state.page, "/market", "Market")
          step = "press Gacha"
          await press(state.page, "/", "Luster Coin Pack")
          await new Promise((resolve) => setTimeout(resolve, 300))
          step = "read Gacha"
          const read = await within(
            state.page.evaluate(() => document.title),
            limit,
          )
          if (read !== "answered") throw new Error(read)
          total[mode][0]++
        }
      } catch (error) {
        total[mode][1]++
        const started = Date.now()
        const server = await fetch(baseURL + "/api/pay/config").then((response) => response.status)
        const record = {
          mode,
          at: new Date().toISOString(),
          returns: total[mode][0],
          step,
          error: String(error).split("\n").slice(0, 6).join(" / "),
          server: `${server} in ${Date.now() - started} ms`,
          evaluate: await within(
            state.page.evaluate(() => 1),
            5000,
          ),
          events: state.events.slice(-8),
        }
        console.log("STALL " + JSON.stringify(record))
        console.log("BEFORE\n" + state.before + "\nAFTER\n" + processes(state.mark))
        const web = processes(state.mark)
          .split("\n")
          .find((line) => /WebKitWebP|WebProcess/i.test(line))
          ?.split(" ")[0]
        if (web)
          console.log(
            "THREADS\n" +
              shell(
                `ps -L -p ${web} -o tid,stat,pcpu,wchan:28,comm; sleep 2; ps -L -p ${web} -o tid,stat,time,comm | sort -k3 | tail -8`,
              ),
          )
      }
      const closed = await within(state.browser.close(), 10_000)
      if (closed !== "answered") {
        console.log("CLOSE " + closed)
        shell(
          `for f in $(grep -lz "LUS_MARK=${state.mark}$" /proc/[0-9]*/environ 2>/dev/null); do p=\${f#/proc/}; kill -9 \${p%/environ}; done`,
        )
      }
    }
  console.log("TOTAL [returns, stalls] " + JSON.stringify({ worker: info.parallelIndex, ...total }))
})
