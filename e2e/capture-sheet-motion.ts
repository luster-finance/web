// Records how the shared sheets, menus and popovers open and close (LUS-143) on one build.
//
//   bun e2e/capture-sheet-motion.ts <url> <label> [--configs a,b] [--scenarios a,b] [--pass video,strips] [--coin n]
//       [--review <url>] [--by-scenario] [--brief] [--deadline HH:MM:SS]
//
// Writes shots/lus-143/<label>/<browser>-<width>-<motion>/:
//   video/<scenario>.webm            the real-time run, one clip per scenario
//   trace/<scenario>.json            what every painted frame of that run showed (opacity, offset, backdrop, focus)
//   frames/<scenario>/<nn>-<beat>/   one JPEG per 50 ms of each open and close, with frames.json
// The 50 ms frames come from a second run that holds the page clock and every finite animation at the action
// and then steps both together, so a frame is exactly what the build draws at that time. Signed-in scenarios use
// the read-only test wallet (e2e/read-only-wallet.ts) with ?signer=injected: it cannot sign, and nothing here
// routes or fails a request.
import { mkdir, rename, writeFile } from "node:fs/promises"
import { setTimeout as sleep } from "node:timers/promises"

import { chromium, devices, webkit, type Page } from "@playwright/test"

import { useTestWallet } from "./read-only-wallet"

const args = process.argv.slice(2)
const flag = (name: string) => {
  const at = args.indexOf(name)
  return at < 0 ? undefined : args.splice(at, 2)[1]
}
const only = (name: string) => flag(name)?.split(",")
const configFilter = only("--configs")
const scenarioFilter = only("--scenarios")
const passes = only("--pass") ?? ["video", "strips"]
// The coin whose sheet the address opens. Its Activity tab needs history in the build's index.
const coinPath = `/?coin=${flag("--coin") ?? "62"}&lang=en`
// --review <url>: a design-review build whose own wallet fixture is signed in (?review=signed-in). The signed-in
// scenarios then run there, with no test wallet and no sign-in press; the others stay on <url>.
const reviewOrigin = flag("--review")
// --no-clock leaves the page clock running: timers then fire in real time while animations are stepped.
const holdClock = !args.includes("--no-clock")
if (!holdClock) args.splice(args.indexOf("--no-clock"), 1)
// --by-scenario records one scenario on every configuration before the next, in the order --scenarios names
// them, so a run that is cut short loses its last scenarios and never a whole configuration.
const byScenario = args.includes("--by-scenario")
if (byScenario) args.splice(args.indexOf("--by-scenario"), 1)
// --brief keeps the site menu to one open and close and its hand-over with the wallet.
const brief = args.includes("--brief")
if (brief) args.splice(args.indexOf("--brief"), 1)
// --deadline HH:MM:SS (local time, today): no pass starts after it; the passes left over are listed as skipped.
const deadlineText = flag("--deadline")
const deadline = deadlineText
  ? new Date(new Date().toDateString() + " " + deadlineText).getTime()
  : Infinity
if (Number.isNaN(deadline)) throw new Error("--deadline takes HH:MM:SS")
const [url = "", label = "run"] = args
const origin = new URL(url).origin
const out = `shots/lus-143/${label}`
const STEP = 50

const configs = [
  { id: "chromium-1440-normal", browser: "chromium", width: 1440, reduce: false },
  { id: "chromium-390-normal", browser: "chromium", width: 390, reduce: false },
  { id: "webkit-1440-normal", browser: "webkit", width: 1440, reduce: false },
  { id: "webkit-390-normal", browser: "webkit", width: 390, reduce: false },
  { id: "chromium-1440-reduce", browser: "chromium", width: 1440, reduce: true },
  { id: "webkit-390-reduce", browser: "webkit", width: 390, reduce: true },
] as const
// Not part of the standard six; recorded only when --configs names it.
const extraConfigs = [
  { id: "webkit-1440-reduce", browser: "webkit", width: 1440, reduce: true },
] as const
type Config = (typeof configs)[number] | (typeof extraConfigs)[number]

type Probe = {
  traceStart(): void
  traceStop(): unknown[]
  arm(): void
  count(): number
  advance(step: number): { pending: number; tracked: number }
  disarm(): void
  rects(): number[][]
  focus(): Record<string, unknown>
}

// Runs in the page. Reads styles and holds animations; it never changes what the app does.
function installProbe() {
  const watch = "dialog[open], .account > .account-menu, .site-menu-panel, #site-menu-languages"
  const name = (element: Element) =>
    element.tagName.toLowerCase() +
    (element.id ? "#" + element.id : "") +
    (element.getAttribute("aria-label") ? `[${element.getAttribute("aria-label")}]` : "")
  const read = () =>
    [...document.querySelectorAll<HTMLElement>(watch)].map((element) => {
      const style = getComputedStyle(element)
      const matrix = new DOMMatrixReadOnly(style.transform === "none" ? undefined : style.transform)
      const box = element.getBoundingClientRect()
      const dialog = element instanceof HTMLDialogElement
      return {
        key: name(element),
        shown: style.display !== "none",
        opacity: Math.round(Number(style.opacity) * 1000) / 1000,
        y: Math.round(matrix.m42 * 10) / 10,
        scale: Math.round(matrix.a * 1000) / 1000,
        top: Math.round(box.top * 10) / 10,
        height: Math.round(box.height),
        backdrop:
          dialog && element.matches(":modal")
            ? Math.round(Number(getComputedStyle(element, "::backdrop").opacity) * 1000) / 1000
            : null,
        closing: element.hasAttribute("data-closing"),
        inert: element.inert,
      }
    })
  let samples: { t: number; items: ReturnType<typeof read> }[] | null = null
  let started = 0
  let last = ""
  const sample = () => {
    requestAnimationFrame(sample)
    if (!samples) return
    const items = read()
    const text = JSON.stringify(items)
    // Only frames that differ from the one before are kept.
    if (text === last) return
    last = text
    samples.push({ t: Math.round(performance.now() - started), items })
  }
  requestAnimationFrame(sample)

  const tracked = new Map<Animation, number>()
  let step = 0
  let armed = false
  const freeze = () => {
    for (const animation of document.getAnimations()) {
      if (tracked.has(animation)) continue
      const end = animation.effect?.getComputedTiming().endTime
      // Long decorative runs (over a second) are not an overlay's motion; they keep playing.
      if (typeof end !== "number" || !Number.isFinite(end) || end > 1000) continue
      tracked.set(animation, step)
      animation.pause()
      animation.currentTime = 0
    }
  }
  const observer = new MutationObserver(() => {
    if (armed) freeze()
  })
  const probe: Probe = {
    traceStart() {
      samples = []
      last = ""
      started = performance.now()
    },
    traceStop() {
      const result = samples ?? []
      samples = null
      return result
    },
    arm() {
      tracked.clear()
      step = 0
      armed = true
      observer.observe(document, { subtree: true, childList: true, attributes: true })
    },
    count: () => tracked.size,
    advance(next) {
      step = next
      let pending = 0
      for (const [animation, from] of tracked) {
        if (animation.playState !== "paused") continue
        const end = Number(animation.effect?.getComputedTiming().endTime)
        const local = (step - from) * 50
        if (local >= end) animation.finish()
        else {
          animation.currentTime = local
          pending++
        }
      }
      freeze()
      for (const [animation, from] of tracked)
        if (from === step && animation.playState === "paused") pending++
      return { pending, tracked: tracked.size }
    },
    disarm() {
      armed = false
      observer.disconnect()
      for (const animation of tracked.keys()) if (animation.playState === "paused") animation.play()
      tracked.clear()
    },
    rects: () =>
      [...document.querySelectorAll<HTMLElement>(watch)]
        .filter((element) => getComputedStyle(element).display !== "none")
        .map((element) => {
          const { x, y, width, height } = element.getBoundingClientRect()
          return [x, y, width, height].map(Math.round)
        }),
    focus() {
      const active = document.activeElement
      const overlay = active?.closest(watch)
      return {
        tag: active?.tagName.toLowerCase(),
        id: active?.id || undefined,
        className: active?.getAttribute("class") ?? undefined,
        label: active?.getAttribute("aria-label") ?? active?.textContent?.trim().slice(0, 40),
        focusVisible: active?.matches(":focus-visible"),
        inside: overlay ? name(overlay) : null,
        scrollY: Math.round(scrollY),
        htmlOverflow: getComputedStyle(document.documentElement).overflowY,
      }
    },
  }
  window.lus143 = probe
}
declare global {
  interface Window {
    lus143: Probe
  }
}

type Beat = {
  name: string
  act: () => Promise<unknown>
  // Real-time only: a burst of presses has no single start to step from.
  strip?: boolean
  settle?: number
}
type Tools = {
  page: Page
  phone: boolean
  press(selector: string): Promise<void>
  point(x: number, y: number): Promise<void>
  key(key: string): Promise<void>
  swipe(heading: string, dialog: string): Promise<void>
  box(selector: string): Promise<{ x: number; y: number; width: number; height: number }>
  wait(ms: number): Promise<void>
  // A press on the page that lands on no control and no overlay.
  blank(): Promise<void>
}
type Scenario = {
  id: string
  path: string
  wallet?: boolean
  // Where the scenario runs on a design-review build. Without --review such a scenario is skipped when it has
  // no path of its own.
  reviewPath?: string
  ready: string
  beats(tools: Tools): Beat[] | Promise<Beat[]>
}

const accountSheet = "#account-sheet"
const addSol = '#account-menu [role=menuitem][aria-label="Add SOL"]'
const deposit = 'dialog.sheet[aria-label="Add SOL"]'
const coin = "dialog.sheet:has(.coin-view)"
const filter = "dialog.sort-filter[open]"

function closers(t: Tools, dialog: string, heading: string, open: Beat) {
  const close = (name: string, act: Beat["act"]): Beat[] => [
    { ...open, name: `${open.name}-for-${name}` },
    { name: `close-${name}`, act },
  ]
  return [
    ...close("button", () => t.press(`${dialog} .sheet-close`)),
    // The top edge is backdrop for every sheet that is not full height.
    ...close("backdrop", () => t.point(8, 8)),
    ...close("escape", () => t.key("Escape")),
    ...(t.phone ? close("swipe", () => t.swipe(`${dialog} ${heading}`, dialog)) : []),
  ]
}

// The Sort & filter sheet inside an open coin sheet. A coin without history has no filter; its steps then fail
// at once and say so.
function nestedFilter(t: Tools): Beat[] {
  const nested = `${coin} .coin-activity-filter`
  let found = false
  const need = () => {
    if (!found) throw new Error("This coin has no history on this build, so no filter")
  }
  return [
    {
      name: "activity-tab",
      strip: false,
      act: async () => {
        await t.press(`${coin} button:text-is("Activity")`)
        // The history is read from the index and can take a few seconds.
        found = await t.page
          .locator(nested)
          .waitFor({ timeout: 5000 })
          .then(
            () => true,
            () => false,
          )
        need()
      },
    },
    {
      name: "nested-filter-open",
      act: async () => {
        need()
        await t.page.evaluate(
          (selector) => document.querySelector(selector)?.scrollIntoView({ block: "center" }),
          nested,
        )
        await t.press(nested)
      },
    },
    {
      name: "nested-filter-close-button",
      act: async () => {
        need()
        await t.press(`${filter} .sheet-close`)
      },
    },
    {
      name: "nested-filter-open-for-escape",
      act: async () => {
        need()
        await t.press(nested)
      },
    },
    {
      name: "nested-filter-close-escape",
      act: async () => {
        need()
        await t.key("Escape")
      },
    },
    { name: "close-after-nested-escape", act: () => t.key("Escape") },
  ]
}

const scenarios: Scenario[] = [
  {
    id: "wallet-mock",
    path: "/?lang=en&signer=injected",
    reviewPath: "/?review=signed-in&lang=en",
    wallet: true,
    ready: ".account-trigger",
    beats(t) {
      const open: Beat = { name: "open", act: () => t.press(".account-trigger") }
      if (t.phone) return closers(t, accountSheet, ".sheet-heading", open)
      return [
        { ...open, name: "open-for-trigger" },
        { name: "close-trigger", act: () => t.press(".account-trigger") },
        { ...open, name: "open-for-outside" },
        { name: "close-outside", act: () => t.blank() },
        { ...open, name: "open-for-escape" },
        { name: "close-escape", act: () => t.key("Escape") },
        {
          name: "open-keyboard",
          act: async () => {
            await t.page.locator(".account-trigger").focus()
            await t.key("Enter")
          },
        },
        { name: "close-keyboard-escape", act: () => t.key("Escape") },
      ]
    },
  },
  {
    id: "wallet-add-sol-mock",
    path: "/?lang=en&signer=injected",
    reviewPath: "/?review=signed-in&lang=en",
    wallet: true,
    ready: ".account-trigger",
    beats(t) {
      const wallet: Beat = { name: "open-wallet", act: () => t.press(".account-trigger") }
      const handoff: Beat = { name: "switch-to-add-sol", act: () => t.press(addSol) }
      const close = (name: string, act: Beat["act"]): Beat[] => [
        { ...wallet, name: `open-wallet-for-${name}`, strip: false },
        { ...handoff, name: `switch-to-add-sol-for-${name}` },
        { name: `close-add-sol-${name}`, act },
      ]
      return [
        ...close("button", () => t.press(`${deposit} .sheet-close`)),
        ...close("backdrop", () => t.point(8, 8)),
        ...close("escape", () => t.key("Escape")),
        ...(t.phone ? close("swipe", () => t.swipe(`${deposit} .sheet-heading`, deposit)) : []),
        // Add SOL leaves and the avatar is pressed once during its exit: the wallet should open with its first
        // row focused. The log keeps where the focus is after each step.
        { ...wallet, name: "open-wallet-for-reopen", strip: false },
        { ...handoff, name: "switch-to-add-sol-for-reopen", strip: false },
        {
          name: "close-add-sol-then-press-avatar",
          strip: false,
          settle: 1500,
          act: async () => {
            const { x, y, width, height } = await t.box(".account-trigger")
            await t.press(`${deposit} .sheet-close`)
            await t.wait(60)
            await t.point(x + width / 2, y + height / 2)
          },
        },
        { name: "close-wallet-after-reopen", strip: false, act: () => t.key("Escape") },
      ]
    },
  },
  {
    id: "coin",
    path: coinPath,
    ready: coin,
    async beats(t) {
      // The sheet is open from the address. A recent pull in view reopens it; without one the page is loaded again.
      const pull = () =>
        t.page.evaluate(() => {
          const button = [...document.querySelectorAll<HTMLElement>("#m-recent button")].find(
            (button) => {
              const { left, right, top, bottom } = button.getBoundingClientRect()
              return left >= 8 && right <= innerWidth - 8 && top >= 0 && bottom <= innerHeight
            },
          )
          if (!button) return null
          const { x, y, width, height } = button.getBoundingClientRect()
          return { x: x + width / 2, y: y + height / 2 }
        })
      const reopen: Beat = (await pull())
        ? {
            name: "open",
            act: async () => {
              const spot = await pull()
              if (!spot) throw new Error("No recent pull in view")
              await t.point(spot.x, spot.y)
            },
          }
        : {
            name: "open-by-address",
            strip: false,
            act: async () => {
              await t.page.goto(origin + coinPath)
              await t.page.locator(coin).waitFor()
            },
          }
      const all = closers(t, coin, ".sheet-heading", reopen)
      // The first close uses the sheet the address opened.
      return [...all.slice(1), { ...reopen, name: reopen.name + "-for-nested" }, ...nestedFilter(t)]
    },
  },
  {
    // The filter inside the coin sheet on a design-review build, whose fixture gives coin 53 a history.
    id: "coin-nested-mock",
    path: "",
    reviewPath: "/?coin=53&review=guest&lang=en",
    ready: coin,
    beats: (t) => nestedFilter(t),
  },
  {
    id: "sort-filter",
    path: "/market?lang=en",
    ready: "#market-sort-filter[aria-haspopup]",
    beats(t) {
      const open: Beat = { name: "open", act: () => t.press("#market-sort-filter") }
      if (t.phone) return closers(t, filter, ".sort-filter-heading", open)
      return [
        { ...open, name: "open-for-button" },
        { name: "close-button", act: () => t.press(`${filter} .sheet-close`) },
        { ...open, name: "open-for-trigger" },
        { name: "close-trigger", act: () => t.press("#market-sort-filter") },
        { ...open, name: "open-for-outside" },
        { name: "close-outside", act: () => t.blank() },
        { ...open, name: "open-for-escape" },
        { name: "close-escape", act: () => t.key("Escape") },
      ]
    },
  },
  {
    id: "site-menu-mock",
    path: "/?lang=en&signer=injected",
    reviewPath: "/?review=signed-in&lang=en",
    wallet: true,
    ready: ".account-trigger",
    beats(t) {
      const open: Beat = { name: "open", act: () => t.press(".menu-trigger") }
      const language: Beat = { name: "language-open", act: () => t.press(".menu-language") }
      const choose = (lang: string): Beat => ({
        name: `language-choose-${lang}`,
        act: () => t.press(`#site-menu-languages button[lang="${lang}"]`),
      })
      const handOver: Beat[] = [
        // One header menu at a time: opening the other closes this one.
        { ...open, name: "open-for-wallet" },
        { name: "switch-menu-to-wallet", act: () => t.press(".account-trigger") },
        ...(t.phone
          ? [{ name: "close-wallet-button", act: () => t.press(`${accountSheet} .sheet-close`) }]
          : [
              { name: "switch-wallet-to-menu", act: () => t.press(".menu-trigger") },
              { name: "close-menu-escape", act: () => t.key("Escape") },
            ]),
      ]
      if (brief)
        return [
          { ...open, name: "open-for-trigger" },
          { name: "close-trigger", act: () => t.press(".menu-trigger") },
          ...handOver,
        ]
      return [
        { ...open, name: "open-for-trigger" },
        { name: "close-trigger", act: () => t.press(".menu-trigger") },
        { ...open, name: "open-for-outside" },
        { name: "close-outside", act: () => t.blank() },
        { ...open, name: "open-for-escape" },
        { name: "close-escape", act: () => t.key("Escape") },
        { ...open, name: "open-for-language" },
        language,
        { name: "language-close", act: () => t.press(".menu-language") },
        { ...language, name: "language-open-for-choice" },
        choose("ja"),
        { ...open, name: "open-for-english", strip: false },
        { ...language, name: "language-open-for-english", strip: false },
        { ...choose("en"), strip: false },
        ...handOver,
      ]
    },
  },
  {
    id: "rapid-mock",
    path: "/?lang=en&signer=injected",
    reviewPath: "/?review=signed-in&lang=en",
    wallet: true,
    ready: ".account-trigger",
    beats(t) {
      const burst = async (selector: string, gaps: number[], other?: () => Promise<void>) => {
        const { x, y, width, height } = await t.box(selector)
        for (const [index, gap] of gaps.entries()) {
          if (other && index % 2) await other()
          else await t.point(x + width / 2, y + height / 2)
          await t.wait(gap)
        }
      }
      return [
        {
          // Six presses on the wallet, 90 ms apart. On a phone every second press is Escape, because the open
          // sheet covers the avatar; the presses in between land where the avatar is while the sheet closes.
          name: "wallet-burst",
          strip: false,
          settle: 1200,
          act: () =>
            burst(
              ".account-trigger",
              [90, 90, 90, 90, 90, 90],
              t.phone ? () => t.key("Escape") : undefined,
            ),
        },
        { name: "wallet-settle", strip: false, act: () => t.key("Escape") },
        {
          name: "menu-burst",
          strip: false,
          settle: 1200,
          act: () => burst(".menu-trigger", [90, 90, 90, 90, 90, 90]),
        },
        { name: "menu-settle", strip: false, act: () => t.key("Escape") },
      ]
    },
  },
  {
    // The saved result in Profile's history, which only a design-review build can show.
    id: "result-mock",
    path: "",
    reviewPath: "/profile?review=history&lang=en",
    ready: "#p-pulls",
    beats(t) {
      const dialog = "dialog.sheet:has(.result-card)"
      const open: Beat = { name: "open", act: () => t.press("#p-pulls button") }
      return [
        {
          name: "show-pulls",
          strip: false,
          act: () => t.page.getByText("Pulls", { exact: true }).click({ timeout: 5000 }),
        },
        ...closers(t, dialog, ".sheet-heading", open),
      ]
    },
  },
  {
    id: "trade-demo",
    path: "/trade-demo?lang=en",
    ready: "main button:enabled",
    beats(t) {
      const trigger = 'button:text-is("List for sale"), button:text-is("Buy now")'
      const dialog = "dialog.demo-confirm"
      const open: Beat = { name: "open", act: () => t.press(trigger) }
      return [
        { ...open, name: "open-for-button" },
        { name: "close-button", act: () => t.press(`${dialog} .sheet-close`) },
        { ...open, name: "open-for-backdrop" },
        { name: "close-backdrop", act: () => t.point(8, 8) },
        { ...open, name: "open-for-escape" },
        { name: "close-escape", act: () => t.key("Escape") },
      ]
    },
  },
]

function tools(page: Page, phone: boolean): Tools {
  const box = async (selector: string) => {
    const target = page.locator(selector).first()
    await target.waitFor({ state: "attached", timeout: 6000 })
    const found = await target.boundingBox()
    if (!found) throw new Error("No visible box: " + selector)
    return found
  }
  const point = async (x: number, y: number) => {
    if (phone) await page.touchscreen.tap(x, y)
    else {
      await page.mouse.move(x, y)
      await page.mouse.click(x, y)
    }
  }
  return {
    page,
    phone,
    box,
    point,
    wait: (ms) => sleep(ms),
    async blank() {
      const spot = await page.evaluate(() => {
        const busy =
          "a, button, input, select, textarea, summary, label, [role=button], dialog, .account-menu, .site-menu-panel, .site-header, .toast-stack, #main-navigation, .draw-bar"
        for (let y = innerHeight - 140; y > 120; y -= 20)
          for (const x of [12, innerWidth - 12, innerWidth / 2, innerWidth / 4]) {
            const hit = document.elementFromPoint(x, y)
            if (hit && !hit.closest(busy)) return { x, y }
          }
        return null
      })
      if (!spot) throw new Error("No blank spot on the page")
      await point(spot.x, spot.y)
    },
    async press(selector) {
      const { x, y, width, height } = await box(selector)
      await point(x + width / 2, y + height / 2)
    },
    key: (key) => page.keyboard.press(key),
    async swipe(heading, dialog) {
      const handle = await box(heading)
      const sheet = await box(dialog)
      const x = handle.x + handle.width / 2
      const y = handle.y + 10
      const distance = Math.round(sheet.height * 0.45)
      await page.mouse.move(x, y)
      await page.mouse.down()
      for (let part = 1; part <= 8; part++) {
        await page.mouse.move(x, y + (distance * part) / 8)
        await sleep(24)
      }
      // A slow release: the distance closes the sheet, not the speed.
      await sleep(140)
      await page.mouse.up()
    },
  }
}

async function start(config: Config, scenario: Scenario, pass: "video" | "strips", dir: string) {
  const phone = config.width < 640
  const viewport = phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }
  const browser = await (config.browser === "webkit" ? webkit : chromium).launch({ headless: true })
  const { defaultBrowserType: _, ...iphone } = devices["iPhone 14"]
  const context = await browser.newContext({
    ...(phone ? { ...iphone, deviceScaleFactor: 2 } : {}),
    viewport,
    locale: "en-US",
    reducedMotion: config.reduce ? "reduce" : "no-preference",
    recordVideo: pass === "video" ? { dir: `${dir}/video`, size: viewport } : undefined,
  })
  const page = await context.newPage()
  const born = Date.now()
  const problems: string[] = []
  // What the browser reported while the scenario ran: errors, warnings and every address the page itself was at.
  const seen = { warnings: [] as string[], addresses: [] as string[] }
  page.on("pageerror", (error) => problems.push("pageerror: " + error.message))
  page.on("console", (message) => {
    if (message.type() === "error") problems.push("console: " + message.text().slice(0, 200))
    if (message.type() === "warning") seen.warnings.push(message.text().slice(0, 200))
  })
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) seen.addresses.push(frame.url())
  })
  await page.addInitScript(installProbe)
  const review =
    reviewOrigin && scenario.reviewPath
      ? new URL(scenario.reviewPath, reviewOrigin).href
      : undefined
  if (scenario.wallet && !review) await useTestWallet(page)
  if (pass === "strips" && holdClock) await page.clock.install()
  await page.goto(review ?? origin + scenario.path, { waitUntil: "load" })
  if (scenario.wallet && !review) {
    await page.locator(".account .sign-in").click({ timeout: 20_000 })
    await page.locator(".account-trigger").waitFor({ timeout: 20_000 })
  }
  await page.locator(scenario.ready).first().waitFor({ timeout: 20_000 })
  await page.evaluate(() => document.fonts.ready)
  await sleep(1200)
  const expected = new URL(review ?? origin).host
  // Read before the page closes: where it ended, and whether it ever left the host it was sent to.
  const observe = () => ({
    finalUrl: page.url(),
    expectedHost: expected,
    stayedOnHost:
      new URL(page.url()).host === expected &&
      seen.addresses.every(
        (address) => address === "about:blank" || new URL(address).host === expected,
      ),
    warnings: seen.warnings,
  })
  return { browser, context, page, phone, born, problems, observe }
}

type Outcome = {
  beat: string
  ok: boolean
  error?: string
  at?: number
  focus?: unknown
  frames?: number
  tracked?: number
}

async function video(config: Config, scenario: Scenario, dir: string) {
  const run = await start(config, scenario, "video", dir)
  const { page, phone, born } = run
  const outcomes: Outcome[] = []
  const traces: Record<string, unknown> = {}
  let observed: ReturnType<typeof run.observe> | undefined
  try {
    for (const beat of await scenario.beats(tools(page, phone))) {
      const at = Date.now() - born
      try {
        await page.evaluate(() => window.lus143.traceStart())
        await beat.act()
        await sleep(beat.settle ?? 800)
        traces[beat.name] = await page.evaluate(() => window.lus143.traceStop())
        outcomes.push({
          beat: beat.name,
          ok: true,
          at,
          focus: await page.evaluate(() => window.lus143.focus()),
        })
      } catch (error) {
        outcomes.push({ beat: beat.name, ok: false, at, error: String(error).slice(0, 300) })
        await page.screenshot({ path: `${dir}/failed/${scenario.id}-video-${beat.name}.png` })
      }
    }
  } finally {
    observed = run.observe()
    const clip = page.video()
    await run.context.close()
    await run.browser.close()
    const path = await clip?.path()
    if (path) await rename(path, `${dir}/video/${scenario.id}.webm`)
  }
  await writeFile(`${dir}/trace/${scenario.id}.json`, JSON.stringify(traces))
  return { outcomes, problems: run.problems, observed }
}

async function strips(config: Config, scenario: Scenario, dir: string) {
  const run = await start(config, scenario, "strips", dir)
  const { page, phone } = run
  const outcomes: Outcome[] = []
  let observed: ReturnType<typeof run.observe> | undefined
  try {
    const beats = await scenario.beats(tools(page, phone))
    for (const [index, beat] of beats.entries()) {
      if (beat.strip === false) {
        try {
          await beat.act()
          await sleep(beat.settle ?? 800)
          outcomes.push({ beat: beat.name, ok: true })
        } catch (error) {
          outcomes.push({ beat: beat.name, ok: false, error: String(error).slice(0, 300) })
        }
        continue
      }
      const folder = `${dir}/frames/${scenario.id}/${String(index + 1).padStart(2, "0")}-${beat.name}`
      await mkdir(folder, { recursive: true })
      let held = false
      try {
        if (holdClock) {
          await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 250)
          held = true
        }
        await page.evaluate(() => window.lus143.arm())
        await beat.act()
        // A framework can render one task after the press. Wait for the first held animation, in real time.
        for (let wait = 0; wait < 15 && !(await page.evaluate(() => window.lus143.count())); wait++)
          await sleep(20)
        const frames: { t: number; file: string; rects: number[][] }[] = []
        const shoot = async (step: number) => {
          const file = String(step * STEP).padStart(3, "0") + ".jpg"
          await page.screenshot({ path: `${folder}/${file}`, type: "jpeg", quality: 88 })
          frames.push({
            t: step * STEP,
            file,
            rects: await page.evaluate(() => window.lus143.rects()),
          })
        }
        await shoot(0)
        let tracked = await page.evaluate(() => window.lus143.count())
        for (let step = 1; step <= 14; step++) {
          if (held) await page.clock.runFor(STEP)
          const state = await page.evaluate((step) => window.lus143.advance(step), step)
          tracked = Math.max(tracked, state.tracked)
          await shoot(step)
          // Two frames after an instant change show that nothing follows it.
          if (!state.pending && step >= 2) break
        }
        await writeFile(
          `${folder}/frames.json`,
          JSON.stringify({ beat: beat.name, viewport: page.viewportSize(), tracked, frames }),
        )
        outcomes.push({
          beat: beat.name,
          ok: true,
          frames: frames.length,
          tracked,
          focus: await page.evaluate(() => window.lus143.focus()),
        })
      } catch (error) {
        outcomes.push({ beat: beat.name, ok: false, error: String(error).slice(0, 300) })
        await page
          .screenshot({ path: `${dir}/failed/${scenario.id}-strips-${beat.name}.png` })
          .catch(() => {})
      } finally {
        await page.evaluate(() => window.lus143.disarm()).catch(() => {})
        if (held) await page.clock.resume().catch(() => {})
        await sleep(350)
      }
    }
  } finally {
    observed = run.observe()
    await run.context.close()
    await run.browser.close()
  }
  return { outcomes, problems: run.problems, observed }
}

const chosenConfigs = ([...configs, ...extraConfigs] as Config[]).filter((config) =>
  configFilter ? configFilter.includes(config.id) : configs.some(({ id }) => id === config.id),
)
const chosenScenarios = (
  scenarioFilter
    ? scenarioFilter.flatMap((id) => scenarios.filter((scenario) => scenario.id === id))
    : scenarios
).filter((scenario) => scenario.path || reviewOrigin)
const jobs = byScenario
  ? chosenScenarios.flatMap((scenario) => chosenConfigs.map((config) => ({ config, scenario })))
  : chosenConfigs.flatMap((config) => chosenScenarios.map((scenario) => ({ config, scenario })))
const clock = () => new Date().toTimeString().slice(0, 8)
const summary = {
  url,
  review: reviewOrigin ?? null,
  started: clock(),
  ended: "",
  deadline: deadlineText ?? null,
  passes: [] as Record<string, unknown>[],
  skipped: [] as string[],
}
for (const { config, scenario } of jobs) {
  const dir = `${out}/${config.id}`
  for (const part of ["video", "trace", "frames", "failed"])
    await mkdir(`${dir}/${part}`, { recursive: true })
  for (const pass of ["video", "strips"] as const) {
    if (!passes.includes(pass)) continue
    if (Date.now() > deadline) {
      summary.skipped.push(`${config.id} ${scenario.id} ${pass}`)
      continue
    }
    const began = Date.now()
    let result: Awaited<ReturnType<typeof video>> | { error: string }
    try {
      result = await (pass === "video" ? video : strips)(config, scenario, dir)
    } catch (error) {
      result = { error: String(error).slice(0, 400) }
    }
    const target = reviewOrigin && scenario.reviewPath ? reviewOrigin : url
    await writeFile(
      `${dir}/log-${scenario.id}-${pass}.json`,
      JSON.stringify(
        {
          url: target,
          fixture:
            reviewOrigin && scenario.reviewPath
              ? "design-review wallet (cannot sign)"
              : scenario.wallet
                ? "read-only test wallet (cannot sign)"
                : "none",
          config: config.id,
          scenario: scenario.id,
          pass,
          ...result,
        },
        null,
        1,
      ),
    )
    const failed = "error" in result ? "FAILED " + result.error : ""
    const bad = "outcomes" in result ? result.outcomes.filter((outcome) => !outcome.ok) : []
    const seconds = Math.round((Date.now() - began) / 1000)
    summary.passes.push({
      at: clock(),
      config: config.id,
      scenario: scenario.id,
      pass,
      seconds,
      error: "error" in result ? result.error : undefined,
      steps: "outcomes" in result ? result.outcomes.length : 0,
      failedSteps: bad.map((outcome) => outcome.beat),
      finalUrl: "observed" in result ? result.observed?.finalUrl : undefined,
      stayedOnHost: "observed" in result ? result.observed?.stayedOnHost : undefined,
      consoleErrorsAndPageErrors: "problems" in result ? result.problems : undefined,
      consoleWarnings: "observed" in result ? result.observed?.warnings : undefined,
    })
    console.log(
      `${clock()} ${config.id} ${scenario.id} ${pass} ${seconds}s`,
      failed,
      bad.map((outcome) => `${outcome.beat}: ${outcome.error}`).join(" | "),
    )
  }
}
summary.ended = clock()
await mkdir(out, { recursive: true })
await writeFile(`${out}/run-summary.json`, JSON.stringify(summary, null, 1))
const count = (pick: (pass: Record<string, unknown>) => unknown) =>
  summary.passes.filter((pass) => {
    const value = pick(pass)
    return Array.isArray(value) ? value.length > 0 : Boolean(value)
  }).length
console.log(
  `${summary.started}-${summary.ended}: ${summary.passes.length} passes, ` +
    `${count((pass) => pass.error)} failed to run, ` +
    `${count((pass) => pass.failedSteps)} with failed steps, ` +
    `${count((pass) => pass.stayedOnHost === false)} left the host, ` +
    `${count((pass) => pass.consoleErrorsAndPageErrors)} with console or page errors, ` +
    `${count((pass) => pass.consoleWarnings)} with warnings, ` +
    `${summary.skipped.length} skipped at the deadline`,
)
