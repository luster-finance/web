import { expect, test } from "@playwright/test"

const origin = process.env.FIXED_CHECKOUT_PREVIEW_URL

test.skip(!origin, "Staged read-only LUS-127 Worker URL is required")

for (const locale of ["en", "ja"])
  for (const width of [1440, 390, 360])
    test(`all gacha stats fit their columns in ${locale} at ${width}px`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: width < 500 ? 844 : 1000 })
      await page.goto(`${origin}/?review=single-signature&lang=${locale}`)
      const price = page.locator("#m-price")
      await expect(price.getByText("0.00012", { exact: true })).toBeVisible()
      await expect(price.getByText("SOL", { exact: true })).toBeVisible()
      await expect(page.locator("html")).toHaveAttribute("lang", locale)
      await expect(page.locator("#m-left")).toContainText("/100")
      await page.evaluate(() => document.fonts.ready)

      const statsPanel = page.locator(".gacha-stats")
      if (process.env.CI) await statsPanel.screenshot({ path: testInfo.outputPath("price.png") })
      const stats = await statsPanel.evaluate((stats) =>
        Array.from(stats.children, (cell) => {
          const bounds = cell.getBoundingClientRect()
          const values = Array.from(cell.querySelectorAll("dd"), (value) => {
            const text = document.createRange()
            text.selectNodeContents(value)
            return Array.from(text.getClientRects(), (rect) => ({
              left: rect.left,
              right: rect.right,
            }))
          }).flat()
          return {
            left: bounds.left,
            right: bounds.right,
            heading: cell.querySelector("dt")!.getBoundingClientRect().top,
            values,
          }
        }),
      )
      expect(stats).toHaveLength(3)
      const top = stats[0].heading
      for (const { left, right, heading, values } of stats) {
        expect(Math.abs(heading - top)).toBeLessThan(1)
        for (const value of values) {
          expect(value.left).toBeGreaterThanOrEqual(left - 0.5)
          expect(value.right).toBeLessThanOrEqual(right + 0.5)
        }
      }
      const number = (await price.getByText("0.00012", { exact: true }).boundingBox())!
      const unit = (await price.getByText("SOL", { exact: true }).boundingBox())!
      if (unit.y >= number.y + number.height) expect(unit.x).toBeCloseTo(number.x, 0)
    })
