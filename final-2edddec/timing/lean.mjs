import { writeFile } from "node:fs/promises"
import { loadavg } from "node:os"
import { chromium } from "/Users/asumayamada/orca/workspaces/web/lus-121-menu-motion/node_modules/playwright/index.mjs"

const [candidate, baseline, css, original, output] = process.argv.slice(2)
const count = Number(process.env.LUS121_OPERATIONS ?? 30)
const conditions = [
  { name: "none", rtt: 0, cpu: 1 },
  { name: "rtt150_cpu4", rtt: 150, cpu: 4 },
  { name: "rtt400_cpu4", rtt: 400, cpu: 4 },
]
const order = ["/market", "/profile", "/"]
const results = []
const browser = await chromium.launch()

function observeTap({ path, native }) {
  const link = document.querySelector(`#main-navigation a[data-locale-path="${path}"]`)
  if (!link) throw new Error(`Missing menu link for ${path}`)
  const content = document.getElementById("content")
  const before = new Set(document.getAnimations())
  const t0 = performance.now()
  link.click()
  return new Promise(resolve => {
    const tick = () => {
      const duration = performance.now() - t0
      const changed = document.getAnimations().some(animation => {
        const effect = animation.effect
        if (native) return effect?.pseudoElement?.includes("view-transition")
        return !before.has(animation) && effect?.target === content &&
          /^route-enter-[ab]$/.test(animation.animationName)
      })
      if (changed) return resolve(duration)
      if (duration > 3000) return resolve(null)
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
}

async function openSession(label, origin, condition) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const page = await ctx.newPage()
  await page.addInitScript(() => {
    window.layoutShiftTotal = 0
    if (PerformanceObserver.supportedEntryTypes.includes("layout-shift"))
      new PerformanceObserver(list => {
        for (const entry of list.getEntries())
          if (!entry.hadRecentInput) window.layoutShiftTotal += entry.value
      }).observe({ type: "layout-shift", buffered: true })
  })
  const requests = { document: 0, rsc: 0, privy: 0 }
  const errors = []
  page.on("request", request => {
    const url = new URL(request.url())
    if (request.resourceType() === "document") requests.document++
    if (url.searchParams.has("_rsc")) requests.rsc++
    if (/privy/i.test(url.href)) requests.privy++
  })
  page.on("pageerror", error => errors.push(error.message))
  page.on("console", message => {
    if (message.type() === "error") errors.push(message.text())
  })
  await page.goto(origin + "/", { waitUntil: "networkidle" })
  await page.waitForTimeout(1500)
  const cdp = await ctx.newCDPSession(page)
  if (condition.rtt) {
    await cdp.send("Network.enable")
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: condition.rtt,
      downloadThroughput: 1875000,
      uploadThroughput: 937500,
    })
  }
  if (condition.cpu > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: condition.cpu })
  return { ctx, page, label, origin, requests, errors }
}

async function sample(session, path, sequence) {
  const { page, label, origin, requests, errors } = session
  const previous = { ...requests }
  const errorCount = errors.length
  const shiftBefore = await page.evaluate(() => window.layoutShiftTotal)
  const t0 = Date.now()
  const onset = await page.evaluate(observeTap, { path, native: label === "candidate" || label === "original" })
  const delay = 1200 - (Date.now() - t0)
  if (delay > 0) await page.waitForTimeout(delay)
  const end = await page.evaluate(() => ({
    path: location.pathname,
    heading: document.querySelector("#content h1")?.textContent?.trim(),
    cls: window.layoutShiftTotal,
  }))
  return {
    sequence, path, onset, load: loadavg(),
    reached: end.path === path && !!end.heading && new URL(page.url()).origin === origin,
    requests: Object.fromEntries(Object.entries(requests).map(([key, value]) => [key, value - previous[key]])),
    errors: errors.slice(errorCount),
    cls: Math.max(0, end.cls - shiftBefore),
  }
}

try {
  for (const condition of conditions) {
    const sessions = []
    for (const [label, origin] of Object.entries({baseline,candidate,css,original})) sessions.push(await openSession(label,origin,condition))
    try {
      for (const session of sessions) {
        session.group = { label: session.label, origin: session.origin, condition, samples: [], engine: browser.version() }
        results.push(session.group)
      }
      for (let sequence = -3; sequence < count; sequence++) {
        const path = order[(sequence + 3) % order.length]
        const ordered = sequence % 2 === 0 ? sessions : [...sessions].reverse()
        for (const session of ordered) {
          session.group.samples.push(await sample(session, path, sequence))
          await writeFile(output, JSON.stringify(results, null, 2))
        }
      }
    } finally {
      await Promise.all(sessions.map(session => session.ctx.close()))
      await writeFile(output, JSON.stringify(results, null, 2))
    }
  }
} finally {
  await browser.close()
}
