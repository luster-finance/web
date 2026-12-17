// Times a press on the main navigation until the selection and the page body are painted, split into phases.
//
//   bun e2e/measure-navigation.ts <url> <name> [--rounds 30] [--fresh 10] [--width 390] [--only 400]
//   bun e2e/measure-navigation.ts <url> <name> --cdp http://127.0.0.1:9222
//
// --wallet signs in with a Wallet Standard fixture that cannot sign ("direct, not Privy"). Its address owns nothing.
// The new body's fade counts toward bodyHalf and bodyFull.
// --cdp attaches to a Chrome the operator already signed in to; its "first" rows are the first presses after a
// reload. Nothing here signs, sends or records an address. Rows go to shots/lus-117/<name>.json.
import { mkdir, writeFile } from "node:fs/promises"
import { parseArgs } from "node:util"

import { chromium, devices, type BrowserContext, type Page } from "@playwright/test"

import { productionFrame } from "../src/analytics/events"

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    rounds: { type: "string", default: "30" },
    fresh: { type: "string", default: "10" },
    width: { type: "string", default: "390" },
    only: { type: "string" },
    cdp: { type: "string" },
    wallet: { type: "boolean", default: false },
  },
})
const [url = "", name = "run"] = positionals
const origin = new URL(url).origin
const conditions = [
  { label: "no limit", rtt: 0, cpu: 1 },
  { label: "RTT 150, CPU 4x", rtt: 150, cpu: 4 },
  { label: "RTT 400, CPU 4x", rtt: 400, cpu: 4 },
].filter(({ rtt }) => values.only === undefined || String(rtt) === values.only)
const pages = {
  "/": { body: ".market", data: "#m-left" },
  "/market": { body: ".market-catalog", data: "#market-left" },
  "/profile": { body: ".profile", data: "#p-wallet" },
} as const
type Path = keyof typeof pages
const loop: Path[] = ["/market", "/profile", "/"]

type Marks = Record<string, number | null>
type Row = {
  condition: string
  to: Path
  visit: "first" | "repeat"
  signedIn: boolean
  rsc: number
  marks: Marks
  // Server-Timing of the page payload and the reads. The public build sends none.
  server: string[]
  api: { path: string; start: number; ttfb: number; end: number; server: string[] }[]
}

// Runs in the page. Every mark is milliseconds after the click event's own timestamp.
function install() {
  performance.setResourceTimingBufferSize(50_000)
  type Run = {
    at: number
    path: string
    body: string
    data: string
    marks: Marks
    seen: Set<string>
  }
  let run: Run | undefined
  let active: ViewTransition | undefined
  const mark = (label: string, target = run) => {
    if (target && target.at !== Infinity && target.marks[label] === undefined)
      target.marks[label] = performance.now() - target.at
  }
  Object.assign(window, {
    navigationProbe: {
      arm: (path: string, body: string, data: string) => {
        run = { at: Infinity, path, body, data, marks: {}, seen: new Set() }
      },
      read: () => run && { at: run.at, marks: run.marks },
    },
  })
  document.addEventListener(
    "click",
    (event) => {
      if (run?.at === Infinity) run.at = event.timeStamp
    },
    true,
  )
  // The browser's own figure for the first frame after the press, raster and picture decoding included. The other
  // marks end when the main thread has painted. Rounded to 8 ms; a faster press than 16 ms leaves no entry.
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries())
      if (run && entry.name === "click" && Math.abs(entry.startTime - run.at) < 1)
        run.marks.presented = entry.duration
  }).observe({ type: "event", durationThreshold: 16 } as PerformanceObserverInit)
  // Dispatched from the layout effect of the new page.
  document.addEventListener("luster-route", () => mark("commit"))
  const start = document.startViewTransition?.bind(document)
  if (start)
    document.startViewTransition = (update) => {
      mark("transitionStart")
      const transition = start(async () => {
        mark("transitionCaptured")
        if (typeof update === "function") await update()
      })
      active = transition
      void transition.ready.then(
        () => mark("transitionReady"),
        () => {},
      )
      void transition.finished.finally(() => {
        mark("transitionFinished")
        if (active === transition) active = undefined
      })
      return transition
    }
  const opacity = (pseudo: string) => {
    const style = getComputedStyle(document.documentElement, pseudo)
    return style.display === "none" ? 0 : Number(style.opacity)
  }
  // The first window is done when its heading and every card that reaches into it are laid out with their
  // pictures decoded, and the list runs past the bottom edge. Profile has rows and a wallet card instead.
  const filled = (page: Element) => {
    if (!page.querySelector("h1")?.textContent) return false
    // Profile shows its wallet card and the selected tab, filled or with the rows it waits for.
    if (run?.path === "/profile")
      return [...page.querySelectorAll("#p-wallet, #p-coins")].every(
        (part) => part.firstElementChild && part.getBoundingClientRect().height > 0,
      )
    const list = page.querySelector(".prizes")
    if (!list) return false
    const cards = [...list.children].map((card) => ({ card, box: card.getBoundingClientRect() }))
    const inside = cards.filter(({ box }) => box.height > 0 && box.top < innerHeight)
    // Every row that reaches into the window is whole: a later card exists, or the last row is complete.
    const columns = cards.filter(({ box }) => box.top === cards[0]?.box.top).length
    const whole = cards.length > inside.length || inside.length % columns === 0
    if (!whole || (cards.at(-1)?.box.bottom ?? 0) < innerHeight) return false
    return inside.every(({ card }) =>
      [...card.querySelectorAll("img")].every((image) => image.complete && image.naturalWidth > 0),
    )
  }
  // What a frame shows. While a transition runs the page itself is hidden behind its snapshots.
  const visible = () => {
    if (!run || run.at === Infinity) return
    const phone = matchMedia("(max-width: 639px)").matches
    const tab = document.querySelector(`#main-navigation a[data-locale-path="${run.path}"]`)
    const tabs = active
      ? opacity(`::view-transition-new(${phone ? "bottom-tabs" : "site-header"})`)
      : 1
    if (
      (tab?.getAttribute("aria-current") === "page" || tab?.hasAttribute("data-pressed")) &&
      tabs > 0
    )
      run.seen.add("selected")
    const shownPage = document.querySelector(
      `#content > [data-route-skeleton="${run.path}"] ${run.body}, #content > ${run.body}`,
    )
    if (
      shownPage &&
      filled(shownPage) &&
      (!active || opacity("::view-transition-new(route-content)") > 0)
    )
      run.seen.add("viewport")
    const body = document.querySelector(`#content ${run.body}:not([data-route-skeleton] *)`)
    if (body?.querySelector("h1")?.textContent) {
      // The new body's own fade (LUS-115) or, during a transition, its snapshot.
      const fade = Number(getComputedStyle(document.getElementById("content")!).opacity)
      const shown = active ? opacity("::view-transition-new(route-content)") : fade
      if (shown > 0) run.seen.add("bodyFirst")
      if (shown >= 0.5) run.seen.add("bodyHalf")
      if (!active && fade === 1) run.seen.add("bodyFull")
      const text = document.querySelector(run.data)
      if (shown > 0 && text && !text.querySelector(".sk") && !/^—?$/.test(text.textContent.trim()))
        run.seen.add("data")
    }
  }
  const frame = () => {
    visible()
    const pressed = run
    const seen = [...(run?.seen ?? [])]
    // The message runs after this frame's style, layout and paint.
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = () => {
      for (const label of seen) mark(label, pressed)
      port1.close()
    }
    port2.postMessage(null)
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
}

function installWallet() {
  const accounts = [{ address: "11111111111111111111111111111111", chains: ["solana:devnet"] }]
  const wallet = {
    version: "1.0.0",
    name: "Read-only test wallet",
    icon: "data:image/svg+xml,<svg/>",
    chains: ["solana:devnet"],
    accounts: [],
    features: {
      "standard:connect": { version: "1.0.0", connect: async () => ({ accounts }) },
      "solana:signTransaction": {
        version: "1.0.0",
        signTransaction: () => {
          throw new Error("Read-only wallet")
        },
      },
    },
  }
  const register = (api: { register: (wallet: unknown) => void }) => api.register(wallet)
  window.addEventListener("wallet-standard:app-ready", (event) =>
    register((event as CustomEvent).detail),
  )
  window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: register }))
}

async function throttle(page: Page, rtt: number, cpu: number) {
  const client = await page.context().newCDPSession(page)
  await client.send("Network.enable")
  // A measuring run is not a visit. Keep it out of the public site's analytics.
  await client.send("Network.setBlockedURLs", {
    urls: ["*googletagmanager.com*", "*google-analytics.com*", productionFrame + "*"],
  })
  await client.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: rtt,
    downloadThroughput: -1,
    uploadThroughput: -1,
  })
  await client.send("Emulation.setCPUThrottlingRate", { rate: cpu })
}

type Probe = {
  navigationProbe: {
    arm: (path: string, body: string, data: string) => void
    read: () => { at: number; marks: Marks } | undefined
  }
}
async function press(page: Page, to: Path, condition: string, visit: Row["visit"]): Promise<Row> {
  const { body, data } = pages[to]
  await page.evaluate((args) => (window as unknown as Probe).navigationProbe.arm(...args), [
    to,
    body,
    data,
  ] as [string, string, string])
  const box = (await page.locator(`#main-navigation a[data-locale-path="${to}"]`).boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await page.waitForFunction(
    () => {
      const run = (window as unknown as Probe).navigationProbe.read()
      const marks = run?.marks
      return [marks?.bodyFull, marks?.selected, marks?.viewport].every((at) => at !== undefined)
    },
    undefined,
    { timeout: 30_000 },
  )
  await page.waitForTimeout(condition === "no limit" ? 500 : 1_300) // let the page's own reads finish
  return page.evaluate(
    ({ to, condition, visit }) => {
      const { at, marks } = (window as unknown as Probe).navigationProbe.read()!
      const entries = (performance.getEntriesByType("resource") as PerformanceResourceTiming[])
        .filter(({ startTime, name }) => startTime >= at && name.startsWith(location.origin))
        .map((entry) => ({ ...entry.toJSON(), url: new URL(entry.name) }))
      const rsc = entries.filter(
        ({ url }) => url.searchParams.has("_rsc") || url.pathname.endsWith(".rsc"),
      )
      const own = rsc.find(
        ({ url }) =>
          url.pathname.replace(/\.rsc$/, "") === to ||
          (to === "/" && /^\/(index\.rsc)?$/.test(url.pathname)),
      )
      const describe = (list: readonly PerformanceServerTiming[] = []) =>
        list.map(({ name, duration, description }) => `${name}=${duration} ${description}`.trim())
      const since = (time: number | undefined) => (time === undefined ? null : time - at)
      return {
        condition,
        to,
        visit,
        signedIn: !!document.querySelector(".account-trigger"),
        rsc: rsc.length,
        marks: {
          rscStart: since(own?.startTime),
          rscTtfb: since(own?.responseStart),
          rscEnd: since(own?.responseEnd),
          ...marks,
        },
        server: describe(own?.serverTiming),
        api: entries
          .filter(({ url }) => url.pathname.startsWith("/api/"))
          .map(({ url, startTime, responseStart, responseEnd, serverTiming: entry }) => ({
            path: url.pathname + (url.searchParams.has("owner") ? " (owner)" : ""),
            start: startTime - at,
            ttfb: responseStart - at,
            end: responseEnd - at,
            server: describe(entry),
          })),
      }
    },
    { to, condition, visit },
  )
}

async function open(page: Page, condition: (typeof conditions)[number]) {
  await throttle(page, 0, 1)
  await page.goto(origin + "/?lang=ja" + (values.wallet ? "&signer=injected" : ""), {
    waitUntil: "load",
  })
  await page.locator(".account .sign-in, .account-trigger").first().waitFor()
  if (values.wallet) {
    await page.locator(".account .sign-in").click()
    await page.locator(".account-trigger").waitFor()
  }
  await throttle(page, condition.rtt, condition.cpu)
  // Long enough for a warm-up to finish on the slowest condition; the cold press has its own E2E.
  await page.waitForTimeout(4_000)
}

const rows: Row[] = []
const rounds = Number(values.rounds)
const fresh = Number(values.fresh)
const width = Number(values.width)
const phone = width < 640
const options = phone
  ? { ...devices["iPhone 14"], defaultBrowserType: undefined, viewport: { width, height: 844 } }
  : { viewport: { width, height: 1000 } }
const browser = values.cdp ? await chromium.connectOverCDP(values.cdp) : await chromium.launch()
const attached = values.cdp ? browser.contexts()[0] : undefined
async function session(work: (page: Page) => Promise<void>) {
  const context: BrowserContext = attached ?? (await browser.newContext(options))
  const page = await context.newPage()
  if (attached) await page.setViewportSize({ width, height: phone ? 844 : 1000 })
  await page.addInitScript(install)
  if (values.wallet) await page.addInitScript(installWallet)
  try {
    await work(page)
  } finally {
    await page.close()
    if (!attached) await context.close()
  }
}
for (const condition of conditions) {
  for (let n = 0; n < fresh; n++)
    await session(async (page) => {
      await open(page, condition)
      for (const to of loop) {
        const row = await press(page, to, condition.label, to === "/" ? "repeat" : "first")
        if (to !== "/") rows.push(row)
      }
    })
  await session(async (page) => {
    await open(page, condition)
    for (const to of loop) await press(page, to, condition.label, "repeat")
    for (let n = 0; n < rounds; n++)
      for (const to of loop) rows.push(await press(page, to, condition.label, "repeat"))
  })
}
await browser.close()

const at = (list: number[], part: number) =>
  list.length
    ? Math.round(
        [...list].sort((a, b) => a - b)[
          Math.min(list.length - 1, Math.ceil(list.length * part) - 1)
        ],
      )
    : null
const columns = [
  "selected",
  "viewport",
  "presented",
  "bodyFirst",
  "bodyHalf",
  "bodyFull",
  "data",
  "rscStart",
  "rscTtfb",
  "rscEnd",
  "transitionStart",
  "transitionCaptured",
  "commit",
  "transitionReady",
  "transitionFinished",
]
const summary: Record<string, string | number>[] = []
for (const { label } of conditions)
  for (const visit of ["first", "repeat"] as const)
    for (const to of loop) {
      const group = rows.filter((r) => r.condition === label && r.visit === visit && r.to === to)
      if (!group.length) continue
      const cell = (column: string) => {
        const list = group
          .map(({ marks }) => marks[column])
          .filter((value) => typeof value === "number")
        return list.length ? `${at(list, 0.5)}/${at(list, 0.95)}` : "—"
      }
      summary.push({
        condition: label,
        visit,
        to,
        n: group.length,
        rsc: group.reduce((total, { rsc }) => total + rsc, 0) / group.length,
        ...Object.fromEntries(columns.map((column) => [column, cell(column)])),
      })
    }
await mkdir("shots/lus-117", { recursive: true })
await writeFile(
  `shots/lus-117/${name}.json`,
  JSON.stringify(
    {
      origin,
      width,
      rounds,
      fresh,
      at: new Date().toISOString(),
      unit: "ms after click, p50/p95",
      summary,
      rows,
    },
    null,
    1,
  ) + "\n",
)
const table = (list: string[]) =>
  console.table(
    summary.map((row) =>
      Object.fromEntries(
        ["condition", "visit", "to", "n", "rsc", ...list].map((key) => [key, row[key]]),
      ),
    ),
  )
table(["selected", "viewport", "presented", "bodyFirst", "bodyHalf", "bodyFull", "data"])
table(columns.slice(7))
