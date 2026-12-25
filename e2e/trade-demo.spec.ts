import { mkdir } from "node:fs/promises"
import { join } from "node:path"

import { expect, type Page } from "@playwright/test"

import { message } from "../src/i18n/messages"
import { locales } from "../src/i18n/preferences"
import { displayTest as test } from "./display-worker"

const title = "Rialva Mandorla Ducat"
async function capture(page: Page, name: string) {
  if (!process.env.DEMO_SHOTS) return
  await mkdir(process.env.DEMO_SHOTS, { recursive: true })
  await page.screenshot({ path: join(process.env.DEMO_SHOTS, name + ".png"), fullPage: true })
}

for (const width of [1440, 390, 360]) {
  test(`list, switch collectors and buy the same coin at ${width}px`, async ({
    page,
    browser,
    displayURL,
  }) => {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 })
    const errors: string[] = [],
      requests: string[] = []
    page.on("pageerror", (e) => errors.push(e.message))
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text())
    })
    page.on("request", (r) => requests.push(r.url()))
    const origin = new URL(displayURL).origin
    for (const locale of locales) {
      const t = (s: string) => message(s, locale)
      await page.goto(displayURL + "/trade-demo?lang=" + locale)
      await expect(page.locator("html")).toHaveAttribute("lang", locale)
      await expect(page.getByRole("heading", { name: title })).toBeVisible()
      await page.getByRole("button", { name: t("Reset demo") }).click()
      const facts = page.locator(".demo-facts")
      const history = page.locator(".demo-history li")
      const chart = page.getByRole("figure", { name: t("Price history") })
      await expect(facts).toContainText("Mira")
      await expect(history).toHaveCount(2)
      await expect(chart.locator(".demo-axis strong")).toHaveText("0.25 " + t("demo SOL"))
      if (locale === "en") await capture(page, "before-" + width)
      await page.getByRole("button", { name: t("List for sale") }).click()
      const dialog = page.getByRole("dialog")
      await expect(dialog).toContainText("DEMO")
      const input = dialog.getByRole("textbox")
      await input.fill("0")
      const list = dialog.getByRole("button", { name: t("Confirm listing") })
      await expect(list).toBeDisabled()
      await input.fill("0.375")
      await list.click()
      await expect(history).toHaveCount(2)
      await expect(facts).toContainText(t("Asking price"))
      await page.getByRole("button", { name: t("Switch to buyer") }).click()
      await expect(page.getByRole("combobox")).toHaveValue("Noor")
      await page.getByRole("button", { name: t("Buy now") }).click()
      const confirm = dialog.getByRole("button", { name: t("Confirm purchase") })
      await expect(dialog).toContainText("0.375 " + t("demo SOL"))
      const note = dialog.getByText(t("This demo never moves real assets."))
      await expect(note).toBeInViewport()
      await expect(confirm).toBeInViewport()
      expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
      if (locale === "en") await capture(page, "confirm-" + width)
      await confirm.click()
      await expect(facts.locator("strong").first()).toHaveText("Noor")
      await expect(facts).not.toContainText(t("Asking price"))
      await expect(history).toHaveCount(3)
      await expect(history.first()).toContainText("Mira → Noor")
      await expect(history.first()).toContainText("0.375 " + t("demo SOL"))
      await expect(chart.locator(".demo-axis strong")).toHaveText("0.375 " + t("demo SOL"))
      await expect(chart.locator(".demo-chart-line i")).toHaveCount(3)
      expect(await chart.locator("polyline").getAttribute("points")).toBe("10,85 150,65 290,15")
      expect(await page.locator("body").innerText()).not.toMatch(
        /\b(live|invest|returns|yield|profit|guaranteed)\b|投資|利回り|收益|수익/i,
      )
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
      if (locale === "en") await capture(page, "after-" + width)
      await page.reload()
      await expect(history).toHaveCount(3)
      if (locale === "en") {
        const visitor = await browser.newPage()
        try {
          await visitor.goto(displayURL + "/trade-demo?lang=en")
          await expect(visitor.locator(".demo-history li")).toHaveCount(2)
          await expect(visitor.locator(".demo-facts strong").first()).toHaveText("Mira")
        } finally {
          await visitor.close()
        }
      }
    }
    expect([...new Set(requests.map((url) => new URL(url).origin))]).toEqual([origin])
    expect(requests.filter((url) => new URL(url).pathname.startsWith("/api/"))).toEqual([])
    expect(errors).toEqual([])
    await page.getByRole("link", { name: message("Devnet profile", "ko") }).click()
    await expect(page).toHaveURL(/\/profile\?lang=ko/)
    await expect(page.locator("#p-coins")).toContainText(message("Sign in to see your coins", "ko"))
    await expect(page.locator("body")).not.toContainText("Noor")
    await page.goto(displayURL + "/market?lang=ja")
    const card = page.locator('.prize[href="/coins/79?lang=ja"] .prize-name')
    await expect(card).toHaveText(title)
    const entry = page.getByRole("link", { name: message("Try a demo trade", "ja") })
    await page.evaluate(() => document.fonts.ready)
    for (const label of [page.locator("main h1"), entry]) {
      expect(
        await label.evaluate((el) => {
          const text = document.createRange()
          text.selectNodeContents(el.querySelector("[data-copy]") ?? el)
          const lines = Array.from(text.getClientRects())
          const box = el.getBoundingClientRect()
          return lines.length === 1 && lines[0].left >= box.left && lines[0].right <= box.right
        }),
      ).toBe(true)
    }
    await entry.click()
    await expect(page).toHaveURL(displayURL + "/trade-demo?lang=ja")
    await expect(page.getByRole("heading", { name: title })).toBeVisible()
  })
}
