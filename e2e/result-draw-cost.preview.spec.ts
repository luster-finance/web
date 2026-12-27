import { expect, type Locator } from "@playwright/test"

import { rentPerByte, sampleCost } from "../scripts/pr-preview/purchase-scenarios"
import { drawPrice } from "../src/gacha/draw-price"
import { aboutSol, sol } from "../src/gacha/purchase-view"
import { message } from "../src/i18n/messages"
import { test } from "./test"

const origin = process.env.PR_PREVIEW_URL
test.skip(!origin, "Requires the read-only PR preview")

const price = sol(drawPrice()!)
const cost = aboutSol(sampleCost())
const screens = [
  { width: 1440, height: 1000 },
  { width: 390, height: 844 },
  { width: 390, height: 664 },
  { width: 360, height: 664 },
]
const heights = (row: Locator) =>
  row.evaluate((row) => {
    const actions = row.parentElement!
    const button = actions.querySelector("button")!
    const coins = actions.querySelector("a")!
    const footer = actions.getBoundingClientRect()
    const cost = row.getBoundingClientRect()
    const draw = button.getBoundingClientRect()
    const profile = coins.getBoundingClientRect()
    const css = getComputedStyle(actions)
    return {
      height: footer.height - (parseFloat(css.paddingBottom) - 12),
      row: cost.height,
      draw: draw.height,
      gap: draw.top - cost.bottom,
      horizontalGap: profile.left - draw.right,
      withinViewport: draw.bottom <= innerHeight && profile.right <= innerWidth,
    }
  })

for (const lang of ["en", "ja", "zh-CN", "ko"] as const)
  test(`result draw costs use the same space in every fee state (${lang})`, async ({
    browser,
  }, info) => {
    for (const viewport of screens) {
      const isMobile = viewport.width < 640
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
        reducedMotion: "reduce",
      })
      try {
        const page = await context.newPage()
        const resume = Promise.withResolvers<void>()
        await page.route("**/api/design-rpc?*", async (route) => {
          if (
            route.request().url().includes("fee=loading") &&
            route.request().postDataJSON().method === "getMinimumBalanceForRentExemption"
          ) {
            await resume.promise
            const { id, params } = route.request().postDataJSON()
            const result = (Number(params[0]) + 128) * rentPerByte
            return route.fulfill({ json: { jsonrpc: "2.0", id, result } })
          }
          await route.continue()
        })
        try {
          for (const fee of ["loading", "unavailable", "matched", "mismatched"]) {
            const query = new URLSearchParams({
              lang,
              check: fee === "mismatched" ? fee : "matched",
            })
            if (fee === "loading" || fee === "unavailable") query.set("fee", fee)
            await page.goto(origin + "/?" + query)
            await page.evaluate(() => document.fonts.ready)
            const sheet = page.locator("dialog[open]:has(.result-card)")
            const row = sheet.locator(".sheet-actions #result-draw-cost")
            const amount = row.locator(".draw-cost-fee")
            const button = sheet.locator(".sheet-actions > button")
            await expect(sheet).toBeVisible()
            if (fee === "mismatched") {
              await expect(row).toHaveCount(0)
              await expect(button).toHaveCount(0)
              await expect(sheet.locator(".sheet-actions > a:only-child")).toBeInViewport()
            } else {
              await expect(row.locator(".draw-cost-price")).toHaveText(price)
              if (fee === "loading") await expect(amount.locator(".sk")).toBeVisible()
              else
                await expect(amount).toHaveText(fee === "unavailable" ? "—" : message(cost, lang))
              expect(await heights(row)).toEqual({
                height: 97,
                row: 20,
                draw: 48,
                gap: 4,
                horizontalGap: 8,
                withinViewport: true,
              })
              if (fee === "matched")
                await expect(button).toHaveAccessibleDescription(
                  [
                    message("Per draw", lang),
                    price,
                    message("+ Fee (no refund)", lang),
                    message(cost, lang),
                  ].join(" "),
                )
            }
            if (process.env.A2_RESULT_SCREENSHOTS)
              await info.attach(`${viewport.width}×${viewport.height}-${fee}`, {
                body: await page.screenshot({ animations: "disabled" }),
                contentType: "image/png",
              })
          }
        } finally {
          resume.resolve()
        }
      } finally {
        await context.close()
      }
    }
  })

test("the coin lands at the result image while the fee resolves", async ({ page }, info) => {
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  await page.setViewportSize({ width: 360, height: 664 })
  await page.emulateMedia({ reducedMotion: "no-preference" })
  const resume = Promise.withResolvers<void>()
  await page.route("**/api/design-rpc?*", async (route) => {
    const { method, id, params } = route.request().postDataJSON()
    if (method !== "getMinimumBalanceForRentExemption") return route.continue()
    await resume.promise
    return route.fulfill({
      json: { jsonrpc: "2.0", id, result: (Number(params[0]) + 128) * rentPerByte },
    })
  })
  try {
    await page.goto(origin + "/?lang=en&purchase=ready&review=pack-common&fee=loading")
    const opening = page.getByRole("dialog", { name: "Open your pack" })
    await expect(opening.getByRole("button", { name: "Open the pack" })).toBeVisible()
    const flight = page.evaluate(
      () =>
        new Promise<DOMRect>((resolve) => {
          const observer = new MutationObserver(() => {
            const image = document.querySelector<HTMLImageElement>(".pack-result-handoff img")
            if (!image) return
            observer.disconnect()
            resolve(
              new DOMRect(
                parseFloat(image.style.left),
                parseFloat(image.style.top),
                parseFloat(image.style.width),
                parseFloat(image.style.height),
              ).toJSON(),
            )
          })
          observer.observe(document.body, { subtree: true, childList: true })
        }),
    )
    await opening.getByRole("button", { name: "Open the pack" }).click()
    const endpoint = await flight
    resume.resolve()
    const sheet = page.locator("dialog[open]:has(.result-card)")
    const row = sheet.locator("#result-draw-cost")
    await expect(row.locator(".draw-cost-fee")).toHaveText(cost)
    await expect(sheet.getByRole("heading")).toBeFocused()
    const target = (await sheet.locator(".result-img img").boundingBox())!
    for (const edge of ["x", "y", "width", "height"] as const)
      expect(Math.abs(endpoint[edge] - target[edge]), edge).toBeLessThan(1)
    const lineCount = await sheet.getByRole("heading").evaluate((heading) => {
      const range = document.createRange()
      range.selectNodeContents(heading)
      return range.getClientRects().length
    })
    expect(lineCount).toBe(2)
    const before = await heights(row)
    await sheet.locator(".proof summary").click()
    await expect(sheet.locator(".proof")).toHaveJSProperty("open", true)
    expect(await heights(row)).toEqual(before)
    expect(errors).toEqual([])
    if (process.env.A2_RESULT_SCREENSHOTS)
      await info.attach("Two-line title with provenance and ownership information", {
        body: await page.screenshot({ animations: "disabled" }),
        contentType: "image/png",
      })
  } finally {
    resume.resolve()
  }
})
