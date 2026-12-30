import { expect, type Locator, type Page } from "@playwright/test"

import { displayTest } from "./display-worker"

const widths = [1440, 390]
const locales = ["en", "ja", "zh-CN", "ko"]

async function openChart(page: Page, url: string, locale: string, width: number) {
  await page.setViewportSize({ width, height: 900 })
  await page.clock.setFixedTime("2026-12-20T03:00:00Z")
  await page.goto(`${url}/coins/51?lang=${locale}`)
  const chart = page.getByRole("figure").filter({ has: page.locator(".chart-line") })
  await expect(chart).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  return chart
}

async function expectSeparatedTicks(chart: Locator, checkLowest = false) {
  const geometry = await chart.evaluate((figure) => {
    const plot = figure.querySelector(".chart-plot")!
    const today = figure.querySelector(".chart-foot > :last-child")!
    const dot = figure.querySelector(".chart-end")!
    const dotBox = dot.getBoundingClientRect()
    const line = figure.querySelector<SVGPathElement>(".chart-line")!
    const lineBox = line.getBoundingClientRect()
    const halfStroke = parseFloat(getComputedStyle(line).strokeWidth) / 2
    const drawingRight = Math.max(dotBox.right, lineBox.right + halfStroke)
    const cardRight = figure.getBoundingClientRect().right
    const ticks = Array.from(figure.querySelectorAll(".chart-gutter span"), (tick) => {
      const range = document.createRange()
      range.selectNodeContents(tick)
      const text = range.getBoundingClientRect()
      return {
        text: tick.textContent,
        gap: text.left - drawingRight,
        rightPadding: cardRight - text.right,
        fontSize: getComputedStyle(tick).fontSize,
        dotYDifference: Math.abs((text.top + text.bottom - dotBox.top - dotBox.bottom) / 2),
      }
    })
    return {
      ticks,
      todayOffset: today.getBoundingClientRect().right - plot.getBoundingClientRect().right,
    }
  })
  expect(geometry.ticks).toHaveLength(2)
  expect
    .soft(Math.abs(geometry.todayOffset), "Today aligns with the plot's right edge")
    .toBeLessThanOrEqual(1)
  if (checkLowest) expect(geometry.ticks[1].dotYDifference).toBeLessThan(2)
  for (const tick of geometry.ticks) {
    expect.soft(tick.gap, `${tick.text} gap to the plotted line and dot (px)`).toBeGreaterThan(0)
    expect(tick.rightPadding).toBeCloseTo(13, 0)
    expect(tick.fontSize).toBe("11px")
  }
}

displayTest(
  "price history separates axis labels from the line and latest dot",
  async ({ page, displayURL }) => {
    for (const width of widths) {
      for (const locale of locales) {
        const chart = await openChart(page, displayURL, locale, width)
        if (locale === "zh-CN") {
          // The design-review rates make the 30D and All high (¥2,446) read CN¥101.13.
          await page.evaluate(() => {
            const root = document.documentElement
            root.dataset.rates = JSON.stringify({ EUR: 1, JPY: 174.07, CNY: 7.1966 })
            document.dispatchEvent(new Event("luster-display"))
          })
        }
        const buttons = await chart.locator(".chart-ranges button").all()
        expect(buttons).toHaveLength(3)
        for (const [index, button] of buttons.entries()) {
          await displayTest.step(`${locale}, ${width}px, ${await button.innerText()}`, async () => {
            await button.click()
            await expect(button).toHaveAttribute("aria-pressed", "true")
            if (locale === "zh-CN" && index !== 0)
              await expect(chart.locator(".chart-gutter span").first()).toHaveText("CN¥101.13")
            await expectSeparatedTicks(chart, index === 0)
          })
        }
      }
    }
  },
)

displayTest.describe("without an exchange rate", () => {
  displayTest.use({ fxAvailable: false })

  displayTest(
    "price history fits a fallback Japanese yen label in a Chinese chart",
    async ({ page, displayURL }) => {
      for (const width of widths) {
        const chart = await openChart(page, displayURL, "zh-CN", width)
        await expect(chart.locator(".chart-gutter span").first()).toHaveText("JP¥2,446")
        await expectSeparatedTicks(chart)
      }
    },
  )
})
