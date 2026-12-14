import { writeFileSync } from "node:fs"

// Drives the prototype the way the task lists it and prints one line per check.
// Run from the repository root: bun run docs/mocks/lus-113/prototype/scripts/check.ts
import { chromium, type Browser, type BrowserContextOptions } from "@playwright/test"

import { frameStats, openPrototype, root, type Profile, type Session } from "./drive.ts"

const results: { profile: Profile; check: string; ok: boolean; note: string }[] = []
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
  results.push({ profile, check: name, ok, note })
  console.log(`${ok ? "PASS" : "FAIL"} ${profile} ${name}${note ? " — " + note : ""}`)
  await session.close()
}
const expect = (condition: boolean, message: string) => {
  if (!condition) throw new Error(message)
}

const browser = await chromium.launch()
for (const profile of ["sp", "pc"] as const) {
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
