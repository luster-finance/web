import { expect } from "@playwright/test"

import type { Detail } from "../src/v3/types"
import { test } from "./test"

test.use({ isMobile: true, hasTouch: true, deviceScaleFactor: 3 })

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
        let reads = 0
        await page.route(pool.href, (route) => {
          if (route.request().method() !== "GET") return route.fallback()
          reads++
          return route.fulfill({ status: 503, json: { error: "Unavailable" } })
        })

        await page.goto("/?lang=ja")
        const retry = page.getByRole("button", { name: "再試行", exact: true })
        const summary = page.locator('summary[aria-label="排出率"]')
        const odds = page.locator("details").filter({ has: summary })
        await expect(retry).toBeVisible({ timeout: 5_000 })
        await expect(odds).toHaveJSProperty("open", false)
        await page.evaluate(() => document.fonts.ready)
        expect(reads, "Initial fixture read").toBeGreaterThan(0)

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
        const box = (await (openOdds ? summary : retry).boundingBox())!
        const x = box.x + (target === "Retry top-center" ? box.width / 2 : box.width - 2)
        const y = openOdds ? box.y + box.height - 2 : Math.ceil(box.y - 4)
        const readsBeforeTap = reads
        await page.touchscreen.tap(x, y)

        if (openOdds) {
          await expect
            .soft(odds, "Drop rates opens when tapped next to Retry")
            .toHaveJSProperty("open", true, { timeout: 3_000 })
        } else {
          await expect
            .poll(() => reads - readsBeforeTap, {
              message: "Pool re-reads after touch",
              timeout: 3_000,
            })
            .toBe(1)
          await expect(odds).toHaveJSProperty("open", false)
        }
        expect(reads - readsBeforeTap, "Pool re-reads after touch").toBe(openOdds ? 0 : 1)
      })
    }
  })
}
