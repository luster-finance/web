import { writeFileSync } from "node:fs"

// Drives the prototype the way the task lists it and prints one line per check.
// Run from the repository root: bun run docs/mocks/lus-113/prototype/scripts/check.ts
import { chromium, webkit, type Browser, type BrowserContextOptions } from "@playwright/test"

import { frameStats, openPrototype, root, type Profile, type Session } from "./drive.ts"

const results: { engine: string; profile: Profile; check: string; ok: boolean; note: string }[] = []
let errorCount = 0
let externalRequests = 0

async function check(
  browser: Browser,
  profile: Profile,
  name: string,
  query: string,
  run: (session: Session) => Promise<string | void>,
  options: BrowserContextOptions = {},
) {
  const session = await openPrototype(browser, profile, query, options)
  let ok = true
  let note = ""
  try {
    note = (await run(session)) ?? ""
  } catch (error) {
    ok = false
    note = error instanceof Error ? error.message.split("\n")[0]! : String(error)
  }
  // Every page must stay silent and offline: the document itself is the only request.
  const external = session.requests.filter(
    (url) => !url.startsWith("file:") && !url.startsWith("data:"),
  )
  errorCount += session.errors.length
  externalRequests += external.length
  if (session.errors.length || external.length) {
    ok = false
    note += ` console errors: ${JSON.stringify(session.errors)} requests: ${JSON.stringify(external)}`
  }
  const engine = browser.browserType().name()
  results.push({ engine, profile, check: name, ok, note })
  console.log(`${ok ? "PASS" : "FAIL"} ${engine} ${profile} ${name}${note ? " — " + note : ""}`)
  await session.close()
}
const expect = (condition: boolean, message: string) => {
  if (!condition) throw new Error(message)
}

// One draw per opening. These are the two paths that used to swap it for a new one
// (review of 90c1780), plus their neighbours.
const drawIds = async (s: Session) => (await s.state()).drawId
const focusOrder = (s: Session) =>
  s.page.evaluate(async () => {
    // Tab through the whole page once and describe every stop.
    const stops: { id: string; inResult: boolean; opacity: number }[] = []
    const seen = new Set<Element>()
    for (let i = 0; i < 30; i++) {
      const before = document.activeElement
      await (window as unknown as { __tab: () => Promise<void> }).__tab()
      const node = document.activeElement
      if (!node || node === before || node === document.body || seen.has(node)) break
      seen.add(node)
      let opacity = 1
      for (let up: Element | null = node; up; up = up.parentElement)
        opacity *= Number(getComputedStyle(up).opacity)
      stops.push({
        id: node.id || node.textContent!.trim(),
        inResult: !!node.closest("#result"),
        opacity,
      })
    }
    return stops
  })
async function keepsTheDraw(browser: Browser, profile: Profile) {
  const tab = async (s: Session) => {
    await s.page.exposeFunction("__tab", () => s.page.keyboard.press("Tab"))
  }
  await check(
    browser,
    profile,
    "motion setting turned on while waiting for a slow draw: same draw",
    "delay=1",
    async (s) => {
      const first = await drawIds(s)
      await s.page.keyboard.press("Escape")
      await s.until("wait", 2000)
      await s.page.emulateMedia({ reducedMotion: "reduce" })
      await s.page.waitForTimeout(300)
      const waiting = await s.state()
      expect(
        waiting.phase === "wait" && waiting.drawId === first,
        `${waiting.phase} / draw ${waiting.drawId}`,
      )
      expect(waiting.reducedMotion, "the page did not pick up the setting")
      await s.page.emulateMedia({ reducedMotion: "no-preference" })
      await s.page.waitForTimeout(3400)
      const end = await s.state()
      expect(
        end.phase === "result" && end.drawId === first && end.tier !== null,
        `${end.phase} / draw ${end.drawId}`,
      )
      return `wait / draw ${first} → result / draw ${end.drawId}`
    },
  )
  await check(
    browser,
    profile,
    "motion setting turned on while idle, then tap: same draw",
    "",
    async (s) => {
      const first = await drawIds(s)
      await s.page.emulateMedia({ reducedMotion: "reduce" })
      await s.page.waitForTimeout(200)
      const idle = await s.state()
      expect(idle.phase === "idle" && idle.drawId === first, `${idle.phase} / draw ${idle.drawId}`)
      await s.tap()
      await s.until("result")
      expect((await drawIds(s)) === first, "the draw changed")
    },
  )
  await check(
    browser,
    profile,
    "motion setting turned on during the entrance: same draw, pack lands",
    "",
    async (s) => {
      await s.page.locator("#restart").click()
      const first = await drawIds(s)
      await s.page.emulateMedia({ reducedMotion: "reduce" })
      await s.until("idle", 2000)
      expect((await drawIds(s)) === first, "the draw changed")
    },
  )
  await check(
    browser,
    profile,
    "motion setting turned on mid-swipe: same draw, still in hand",
    "",
    async (s) => {
      const first = await drawIds(s)
      await s.drag(0, 0.5, 300)
      await s.page.emulateMedia({ reducedMotion: "reduce" })
      await s.page.waitForTimeout(200)
      const held = await s.state()
      expect(held.phase === "drag" && held.drawId === first, `${held.phase} / draw ${held.drawId}`)
      await s.move(0.9, 300)
      await s.release()
      await s.until("result")
      expect((await drawIds(s)) === first, "the draw changed")
    },
  )
  await check(
    browser,
    profile,
    "motion setting turned on mid-opening: fades to the same draw",
    "delay=1",
    async (s) => {
      const first = await drawIds(s)
      await s.tap()
      await s.until("open", 4000)
      await s.page.emulateMedia({ reducedMotion: "reduce" })
      await s.until("wait", 2000)
      await s.until("result", 6000)
      const end = await s.state()
      expect(
        end.drawId === first && end.particles === 0,
        `draw ${end.drawId}, ${end.particles} particles`,
      )
    },
  )
  await check(
    browser,
    profile,
    "delay and tear switches do not restart the draw",
    "",
    async (s) => {
      const first = await drawIds(s)
      await s.page.locator("#tearMode").click()
      await s.page.locator("#delay").check()
      const after = await s.state()
      expect(
        after.drawId === first && after.phase === "idle" && after.tear === "clip",
        `draw ${after.drawId}`,
      )
    },
  )
  await check(
    browser,
    profile,
    "before opening, Tab never reaches the hidden result",
    "",
    async (s) => {
      const first = await drawIds(s)
      await tab(s)
      const stops = await focusOrder(s)
      const hidden = stops.filter((stop) => stop.inResult || stop.opacity < 0.9)
      expect(stops.length >= 4 && hidden.length === 0, `hidden stops: ${JSON.stringify(hidden)}`)
      expect(
        stops
          .slice(0, 3)
          .map((stop) => stop.id)
          .join() === "open,sound,skip",
        JSON.stringify(stops.slice(0, 4)),
      )
      // The review's path: four Tabs, then Enter. The fourth stop is now a visible tier chip.
      expect(stops[3]!.id !== "again", "the fourth Tab still lands on Draw again")
      // A script cannot focus or press it either.
      const forced = await s.page.evaluate(() => {
        const again = document.getElementById("again") as HTMLButtonElement
        again.focus()
        const focused = document.activeElement === again
        again.click()
        again.dispatchEvent(new MouseEvent("click", { bubbles: true }))
        return focused
      })
      expect(!forced, "Draw again took focus")
      await s.page.waitForTimeout(100)
      expect((await drawIds(s)) === first, "the draw changed")
      return stops.map((stop) => stop.id).join(" → ")
    },
  )
  await check(
    browser,
    profile,
    "four Tabs and Enter before opening (the review's steps)",
    "tier=common",
    async (s) => {
      for (let i = 0; i < 3; i++) await s.page.keyboard.press("Tab")
      const third = await s.page.evaluate(() => document.activeElement?.id)
      await s.page.keyboard.press("Tab")
      const fourth = await s.page.evaluate(() => ({
        id: document.activeElement?.id,
        label: document.activeElement?.textContent?.trim(),
        inResult: !!document.activeElement?.closest("#result"),
      }))
      expect(third === "skip" && !fourth.inResult && fourth.id !== "again", JSON.stringify(fourth))
      return `the fourth Tab lands on the visible "${fourth.label}" chip`
    },
  )
  await check(
    browser,
    profile,
    "during the opening, Open and the result take no focus",
    "delay=1",
    async (s) => {
      const first = await drawIds(s)
      await s.tap()
      await s.until("wait")
      await tab(s)
      const stops = await focusOrder(s)
      const wrong = stops.filter(
        (stop) => stop.inResult || stop.id === "open" || stop.opacity < 0.9,
      )
      expect(wrong.length === 0 && stops[0]!.id === "sound", JSON.stringify(stops.slice(0, 3)))
      expect((await drawIds(s)) === first, "the draw changed")
    },
  )
  await check(
    browser,
    profile,
    "Draw again works only once the result card is shown",
    "",
    async (s) => {
      const first = await drawIds(s)
      await s.page.keyboard.press("Escape")
      await s.until("result", 2000)
      // The card is still fading in: a click does nothing yet.
      await s.page.evaluate(() => (document.getElementById("again") as HTMLButtonElement).click())
      expect((await drawIds(s)) === first, "a click during the fade-in started a new draw")
      await s.page.waitForFunction(
        () => !(document.getElementById("again") as HTMLButtonElement).disabled,
      )
      await s.page.locator("#again").focus()
      await s.page.keyboard.press("Enter")
      await s.until("idle")
      const second = await s.state()
      expect(second.drawId === first! + 1, `draw ${second.drawId}`)
      const again = await s.page.evaluate(() => {
        const button = document.getElementById("again") as HTMLButtonElement
        return button.disabled && (document.getElementById("result") as HTMLElement).inert
      })
      expect(again, "the result is not inert again in the new session")
    },
  )
}

const browser = await chromium.launch()
const safari = await webkit.launch()
await keepsTheDraw(safari, "pc")
await safari.close()
for (const profile of ["sp", "pc"] as const) {
  await keepsTheDraw(browser, profile)
  await check(
    browser,
    profile,
    "swipe to 40 % and let go: the strip springs back",
    "tier=grail",
    async (s) => {
      const before = await s.state()
      await s.drag(0, 0.4, 400)
      await s.page.waitForTimeout(150) // let the page paint the last move before reading it
      const held = await s.state()
      expect(
        held.phase === "drag" && Math.abs(held.p - 0.4) < 0.02,
        `held at p=${held.p} (${held.phase})`,
      )
      await s.release()
      await s.until("idle", 2000)
      const after = await s.state()
      expect(after.p === 0 && after.drawId === before.drawId, `p=${after.p}`)
      return `p ${held.p.toFixed(2)} → 0, ${held.ticks} ticks`
    },
  )
  await check(browser, profile, "swipe to 90 %: it opens", "tier=grail", async (s) => {
    await s.drag(0, 0.9, 700)
    await s.release()
    await s.until("open", 2000)
    await s.until("result")
    const end = await s.state()
    expect(end.tier === "grail" && end.coin === "nymph", `tier=${end.tier}`)
    return `${end.ticks} ticks, ${end.vibrations} vibration calls, audio ${end.audio}`
  })
  await check(browser, profile, "slow release at 60 %: springs back", "", async (s) => {
    await s.drag(0, 0.6, 600)
    await s.page.waitForTimeout(200)
    await s.release()
    await s.until("idle", 2000)
  })
  await check(browser, profile, "fast flick let go before 85 %: it opens", "", async (s) => {
    const at = await s.flick(0.55, 1.6)
    await s.until("open", 2000)
    expect(at < 0.85, `the flick was already past the threshold at ${at.toFixed(2)}`)
    await s.until("result")
    return `let go at ${Math.round(at * 100)} % moving 1.6 px/ms`
  })
  await check(
    browser,
    profile,
    "a drag that starts on the lower half does not tear",
    "",
    async (s) => {
      const { pack } = await s.state()
      const y = pack.top + pack.height * 0.75
      await s.page.mouse.move(pack.left + 10, y)
      await s.page.mouse.down()
      await s.page.mouse.move(pack.left + pack.width * 0.8, y, { steps: 12 })
      const mid = await s.state()
      await s.page.mouse.up()
      expect(mid.phase === "idle" && mid.p === 0, `phase=${mid.phase} p=${mid.p}`)
    },
  )
  await check(browser, profile, "tap the pack: it opens", "tier=common", async (s) => {
    const before = await s.state()
    await s.tap()
    await s.until("tear", 2000)
    await s.until("result")
    const end = await s.state()
    expect(end.drawId === before.drawId && end.tier === "common", `tier=${end.tier}`)
  })
  await check(browser, profile, "Open button: it opens", "", async (s) => {
    await s.page.locator("#open").click()
    await s.until("result")
  })
  await check(browser, profile, "Enter: it opens", "", async (s) => {
    await s.page.keyboard.press("Enter")
    await s.until("tear", 2000)
    await s.until("result")
  })
  await check(browser, profile, "Space: it opens", "", async (s) => {
    await s.page.keyboard.press("Space")
    await s.until("result")
  })
  await check(
    browser,
    profile,
    "Esc while idle: straight to the result, same draw",
    "",
    async (s) => {
      const before = await s.state()
      await s.page.keyboard.press("Escape")
      await s.until("result", 2000)
      const end = await s.state()
      expect(
        end.drawId === before.drawId && end.tier !== null,
        `draw ${before.drawId} → ${end.drawId}`,
      )
    },
  )
  await check(browser, profile, "Skip during the opening: same draw", "", async (s) => {
    const before = await s.state()
    await s.drag(0, 0.9, 500)
    await s.release()
    await s.until("open", 2000)
    await s.page.locator("#skip").click()
    await s.until("result", 2000)
    const end = await s.state()
    expect(end.drawId === before.drawId, `draw ${before.drawId} → ${end.drawId}`)
  })
  await check(browser, profile, "Draw again: a new draw starts", "", async (s) => {
    await s.page.keyboard.press("Escape")
    await s.until("result", 2000)
    const first = await s.state()
    await s.page.locator("#again").click()
    await s.until("idle")
    const second = await s.state()
    expect(second.drawId === first.drawId! + 1 && second.tier === null, `draw ${second.drawId}`)
  })
  await check(
    browser,
    profile,
    "reduced motion: swipe opens, no particles, sound or vibration",
    "tier=grail",
    async (s) => {
      let particles = 0
      await s.drag(0, 0.9, 600)
      particles += (await s.state()).particles
      await s.release()
      await s.until("reveal")
      particles += (await s.state()).particles
      await s.until("result")
      const end = await s.state()
      expect(end.reducedMotion && particles === 0, `particles=${particles}`)
      expect(
        end.vibrations === 0 && end.audio === "none",
        `vibrations=${end.vibrations} audio=${end.audio}`,
      )
      const loops = await s.page.evaluate(() => document.getAnimations().length)
      expect(loops === 0, `${loops} CSS animations still run`)
    },
    { reducedMotion: "reduce" },
  )
  await check(
    browser,
    profile,
    "reduced motion: tap opens",
    "",
    async (s) => {
      await s.tap()
      await s.until("result")
    },
    { reducedMotion: "reduce" },
  )
  await check(
    browser,
    profile,
    "slow result: white light and a waiting line, then the tier",
    "tier=grail&delay=1",
    async (s) => {
      await s.drag(0, 0.9, 500)
      const started = Date.now()
      await s.release()
      await s.until("wait")
      const waiting = await s.state()
      const shown = await s.page.evaluate(() => ({
        tier: document.getElementById("stage")!.dataset.tier ?? null,
        coin: document.getElementById("coin")!.getAttribute("src"),
        text: document.getElementById("wait")!.textContent,
      }))
      expect(
        waiting.tier === null && shown.tier === null && shown.coin === null,
        "the result leaked early",
      )
      expect(shown.text !== "", "no waiting text")
      await s.page.waitForFunction(() => document.getElementById("stage")!.dataset.tier === "grail")
      const waited = Date.now() - started
      await s.until("result")
      expect((await s.state()).tier === "grail" && waited >= 2900, `waited ${waited} ms`)
      return `the tier colour appeared ${waited} ms after the release`
    },
  )
  await check(
    browser,
    profile,
    "slow result: Esc waits for the same draw",
    "delay=1",
    async (s) => {
      const before = await s.state()
      await s.page.keyboard.press("Escape")
      await s.until("wait", 2000)
      await s.page.keyboard.press("Escape")
      expect((await s.state()).phase === "wait", "Esc left the waiting state")
      await s.until("result", 5000)
      const end = await s.state()
      expect(end.drawId === before.drawId, `draw ${before.drawId} → ${end.drawId}`)
    },
  )
  await check(
    browser,
    profile,
    "?tear=clip: 40 % springs back, 90 % opens",
    "tear=clip",
    async (s) => {
      await s.drag(0, 0.4, 400)
      await s.release()
      await s.until("idle", 2000)
      await s.drag(0, 0.9, 700)
      await s.release()
      await s.until("result")
      expect((await s.state()).tear === "clip", "not in clip mode")
    },
  )
  await check(
    browser,
    profile,
    "no scroll, and touch-action: none only on the pack",
    "",
    async (s) => {
      const styles = await s.page.evaluate(() => {
        const css = (id: string) => getComputedStyle(document.getElementById(id)!)
        return {
          hit: css("hit").touchAction,
          stage: css("stage").touchAction,
          overscroll: css("stage").overscrollBehaviorY,
          scrollable: document.documentElement.scrollHeight > innerHeight,
        }
      })
      expect(styles.hit === "none" && styles.stage === "auto", JSON.stringify(styles))
      expect(styles.overscroll === "contain" && !styles.scrollable, JSON.stringify(styles))
    },
  )
}

// Frame times during the swipe, without video, for both tear modes. Five swipes each,
// at full speed and with the CPU slowed 4x (a rough stand-in for a mid-range phone) and 20x.
const timing: Record<string, ReturnType<typeof frameStats>> = {}
for (const profile of ["sp", "pc"] as const) {
  for (const tear of ["clip", "transform"] as const) {
    for (const slowdown of [1, 4, 20]) {
      const gaps: number[] = []
      for (let run = 0; run < 5; run++) {
        const s = await openPrototype(browser, profile, `tier=common&tear=${tear}&sound=0`)
        const cdp = await s.page.context().newCDPSession(s.page)
        await cdp.send("Emulation.setCPUThrottlingRate", { rate: slowdown })
        await s.drag(0, 0.92, 900)
        await s.release()
        await s.until("open", 4000)
        gaps.push(...(await s.frames()))
        await s.close()
      }
      const key = `${profile} ${tear} cpu/${slowdown}`
      timing[key] = frameStats(gaps)
      console.log(key, JSON.stringify(timing[key]))
    }
  }
}
await browser.close()

const failed = results.filter((result) => !result.ok)
writeFileSync(root + "recordings/check.json", JSON.stringify({ results, timing }, null, 2) + "\n")
console.log(
  `${results.length - failed.length}/${results.length} checks passed, ${errorCount} console errors, ${externalRequests} external requests`,
)
if (failed.length) process.exitCode = 1
