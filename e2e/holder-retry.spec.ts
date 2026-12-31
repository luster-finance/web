import { setTimeout as delay } from "node:timers/promises"

import { expect, type Request } from "@playwright/test"

import type { Detail } from "../src/v3/types"
import { test } from "./test"

const dpr = 3
const observationMs = 1_000

test.use({ isMobile: true, hasTouch: true, deviceScaleFactor: dpr })

for (const width of [360, 390]) {
  test.describe(`Japanese mobile at ${width}px`, () => {
    test.use({ viewport: { width, height: 844 } })

    test("Proof keeps the holder message together at the phrase break", async ({
      page,
      baseURL,
    }) => {
      const asset = new URL("/api/v3/assets/52", baseURL)
      await page.route(asset.href, async (route) => {
        const response = await route.fetch()
        expect(response.status()).toBe(200)
        const detail = (await response.json()) as Detail
        detail.asset.indexed = false
        await route.fulfill({ response, json: detail })
      })

      await page.goto("/coins/52?lang=ja")
      await page.getByRole("tab", { name: "発行・保有情報" }).click()
      const holder = page
        .getByRole("tabpanel")
        .getByRole("definition")
        .filter({
          hasText: /^保有者を\u200b?確認できません$/,
        })
      await expect(holder).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      const lines = await holder.evaluate((element) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
        const range = document.createRange()
        const lines = new Map<number, string>()
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          let offset = 0
          for (const character of node.textContent ?? "") {
            range.setStart(node, offset)
            offset += character.length
            range.setEnd(node, offset)
            if (/^[\s\u200b]$/u.test(character)) continue
            const rect = range.getBoundingClientRect()
            if (rect.width > 0) lines.set(rect.top, (lines.get(rect.top) ?? "") + character)
          }
        }
        return [...lines.values()]
      })

      expect(lines.join("")).toBe("保有者を確認できません")
      expect(lines.at(-1), `Rendered holder lines: ${lines.join(" / ")}`).toMatch(/確認できません$/)
    })

    // routes.spec.ts already exercises the top-left and bottom-right of Retry.
    for (const target of ["Retry top-center", "Retry top-right", "Drop rates bottom-right"]) {
      test(`Gacha dispatches a touch at ${target}`, async ({ page, baseURL }) => {
        const pool = new URL("/api/v3/inventory?page=1&limit=1&status=all", baseURL)
        const reads = new Map<Request, { startedAt: number; finishedAt: number | null }>()
        const isPoolRead = (request: Request) =>
          request.method() === "GET" && request.url() === pool.href
        page.on("request", (request) => {
          if (isPoolRead(request))
            reads.set(request, { startedAt: performance.now(), finishedAt: null })
        })
        page.on("requestfinished", (request) => {
          const read = reads.get(request)
          if (read) read.finishedAt = performance.now()
        })
        await page.route(pool.href, (route) => {
          if (!isPoolRead(route.request())) return route.fallback()
          return route.fulfill({ status: 503, json: { error: "Unavailable" } })
        })

        const [initial] = await Promise.all([
          page.waitForResponse((response) => isPoolRead(response.request())),
          page.goto("/?lang=ja"),
        ])
        expect(initial.status()).toBe(503)
        expect(await initial.finished()).toBeNull()
        const retry = page.getByRole("button", { name: "再試行", exact: true })
        const summary = page.locator('summary[aria-label="排出率"]')
        const odds = page.locator("details").filter({ has: summary })
        await expect(retry).toBeVisible({ timeout: 5_000 })
        await expect(odds).toHaveJSProperty("open", false)
        await page.evaluate(() => document.fonts.ready)

        const openOdds = target === "Drop rates bottom-right"
        if (openOdds) {
          // Touch adjustment can favor Drop rates even when Retry extends into this gap.
          const retryBox = (await retry.boundingBox())!
          const hitsRetry = await retry.evaluate(
            (button, { x, y }) => button.contains(document.elementFromPoint(x, y)),
            { x: retryBox.x + retryBox.width - 43, y: retryBox.y - 5 },
          )
          expect.soft(hitsRetry, "Retry leaves the space toward Drop rates clear").toBe(false)
        }
        const action = openOdds ? summary : retry
        const box = (await action.boundingBox())!
        const point = {
          x: box.x + (target === "Retry top-center" ? box.width / 2 : box.width - 2),
          // Sample the first device pixel at or inside the intended upper edge.
          y: openOdds ? box.y + box.height - 2 : Math.ceil((box.y - 4) * dpr) / dpr,
        }
        const tapTargets = await action.evaluateHandle((element, { x, y }) => {
          function describe(target: Element | null) {
            const control = target?.closest("button, summary")
            return {
              tag: target?.localName ?? null,
              label: control?.getAttribute("aria-label") ?? control?.textContent?.trim() ?? null,
              hit: element.contains(target),
            }
          }
          const targets = {
            direct: describe(document.elementFromPoint(x, y)),
            click: null as
              | (ReturnType<typeof describe> & { trusted: boolean; x: number; y: number })
              | null,
            dpr: devicePixelRatio,
          }
          document.addEventListener(
            "click",
            (event) => {
              targets.click = {
                ...describe(event.target instanceof Element ? event.target : null),
                trusted: event.isTrusted,
                x: event.clientX,
                y: event.clientY,
              }
            },
            { capture: true, once: true },
          )
          return targets
        }, point)

        await expect
          .poll(() => [...reads.values()].every((read) => read.finishedAt !== null), {
            message: "Initial pool requests are finished before touch",
            timeout: 3_000,
          })
          .toBe(true)
        const readsBeforeTap = reads.size
        const readsAfterTap = () => [...reads.values()].slice(readsBeforeTap)
        const tappedAt = performance.now()
        await page.touchscreen.tap(point.x, point.y)

        if (openOdds) {
          await expect
            .soft(odds, "Drop rates opens when tapped next to Retry")
            .toHaveJSProperty("open", true, { timeout: 3_000 })
        } else {
          await expect.soft
            .poll(() => readsAfterTap().some((read) => read.finishedAt !== null), {
              message: "Pool re-read completes after Retry",
              timeout: 3_000,
            })
            .toBe(true)
        }

        // Count late requests for a full interval after the action has taken effect.
        const observationStartedAt = performance.now()
        await delay(observationMs)
        const observed = readsAfterTap()
        const observationEndedAt = performance.now()
        const targets = await tapTargets.jsonValue()
        await tapTargets.dispose()
        await test.info().attach("touch and pool reads", {
          contentType: "application/json",
          body: JSON.stringify({
            point,
            ...targets,
            initial: { status: initial.status(), completed: readsBeforeTap },
            observation: {
              startMsAfterTap: Math.round(observationStartedAt - tappedAt),
              endMsAfterTap: Math.round(observationEndedAt - tappedAt),
              durationMs: observationMs,
            },
            reads: observed.map(({ startedAt, finishedAt }) => ({
              startMsAfterTap: Math.round(startedAt - tappedAt),
              finishMsAfterTap: finishedAt === null ? null : Math.round(finishedAt - tappedAt),
            })),
          }),
        })

        expect.soft(targets.direct, `Direct hit at ${target}`).toMatchObject({ hit: true })
        expect.soft(targets.click, `Trusted click reaches ${target}`).toMatchObject({
          trusted: true,
          hit: true,
        })
        if (!openOdds) await expect(odds).toHaveJSProperty("open", false, { timeout: 3_000 })
        expect(observed, "Pool re-reads after touch observation").toHaveLength(openOdds ? 0 : 1)
      })
    }
  })
}
