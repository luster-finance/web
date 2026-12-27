import { expect, type Locator, type Page } from "@playwright/test"

import { rentPerByte, sampleCost } from "../scripts/pr-preview/purchase-scenarios"
import { drawPrice } from "../src/gacha/draw-price"
import { aboutSol, sol } from "../src/gacha/purchase-view"
import { message } from "../src/i18n/messages"
import { test } from "./test"

const origin = process.env.PR_PREVIEW_URL
test.skip(!origin, "Requires the read-only PR preview")

const locations = [
  { path: "/", row: "#bar-draw-cost", button: "#draw-bar button", unit: "#draw-bar", height: 88 },
  {
    path: "/market",
    row: "#market-draw-cost",
    button: ".pack-link a",
    unit: ".pack-link",
    height: 90,
  },
  {
    path: "/profile",
    row: "#profile-draw-cost",
    button: "#p-wallet a[data-free-draw]",
    unit: "#p-wallet",
    height: 144,
  },
  {
    path: "/coins/51",
    row: "#coin-draw-cost",
    button: ".pack-link a",
    unit: ".pack-link",
    height: 90,
  },
] as const
const rentMethod = "getMinimumBalanceForRentExemption"
const price = sol(drawPrice()!)
const amount = aboutSol(sampleCost())

function geometry(row: Locator) {
  return row.evaluate((node) => {
    const box = node.getBoundingClientRect()
    const contents = (selector: string) => {
      const range = document.createRange()
      range.selectNodeContents(node.querySelector(selector)!)
      return range.getBoundingClientRect()
    }
    const price = contents(".draw-cost-price")
    const label = contents(".draw-cost-label:not(.sr-only)")
    const fee = contents(".draw-cost-fee")
    const button = document
      .querySelector(`[aria-describedby="${node.id}"]`)!
      .getBoundingClientRect()
    return {
      height: box.height,
      buttonGap: button.top - box.bottom,
      textFits:
        price.left >= box.left &&
        fee.right <= box.right + 0.5 &&
        label.right <= fee.left &&
        (price.bottom <= fee.top + 1 || price.right <= label.left),
    }
  })
}

/** The loading placeholder reads the same as the sample amount, so only a fee without one has been read. */
const settled = (fee: Locator) => fee.filter({ hasNot: fee.page().locator(".sk") })

async function open(page: Page, path: string, query: string) {
  await page.goto(`${origin}${path}?${query}`)
  await page.evaluate(() => document.fonts.ready)
}

async function revealBar(page: Page) {
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight))
  await expect(page.locator("#draw-bar")).toBeVisible()
}

for (const lang of ["en", "ja", "zh-CN", "ko"] as const)
  for (const width of [1440, 390, 360])
    test(`draw costs keep their place at ${width}px (${lang})`, async ({ browser }, info) => {
      const mobile = width < 1024
      const localizedAmount = message(amount, lang)
      const context = await browser.newContext({
        viewport: { width, height: mobile ? 664 : 1000 },
        isMobile: mobile,
        hasTouch: mobile,
        reducedMotion: "reduce",
      })
      try {
        for (const point of locations) {
          const page = await context.newPage()
          await page.addInitScript(() => sessionStorage.clear())
          if (point.path === "/" && !mobile) {
            await open(page, "/", `lang=${lang}&purchase=ready`)
            await expect(page.locator("#draw-bar")).toBeHidden()
            await expect(page.locator("#m-action .network-cost dd")).toHaveText(localizedAmount)
            await page.close()
            continue
          }
          const reply = Promise.withResolvers<void>()
          await page.route("**/api/design-rpc?*", async (route) => {
            const { method, id, params } = route.request().postDataJSON()
            if (method !== rentMethod || route.request().url().includes("fee=unavailable"))
              return route.continue()
            await reply.promise
            return route.fulfill({
              json: { jsonrpc: "2.0", id, result: (Number(params[0]) + 128) * rentPerByte },
            })
          })

          const row = page.locator(point.row)
          const fee = row.locator(".draw-cost-fee")
          const button = page.locator(point.button)
          const query = `lang=${lang}&purchase=ready`
          const box = page.locator(point.unit)
          try {
            await open(page, point.path, query + "&fee=loading")
            if (point.path === "/") await revealBar(page)
            await expect(fee.locator(".sk")).toBeVisible()
            await expect(row.locator(".draw-cost-price")).toHaveText(price)
            const loading = await geometry(row)
            expect(loading, point.path).toEqual({
              height: point.path === "/profile" ? 36 : 20,
              buttonGap: 4,
              textFits: true,
            })
            if (point.path !== "/profile" || !mobile)
              expect((await box.boundingBox())!.height).toBe(point.height)
            if (point.path === "/coins/51" && mobile) {
              const bar = await page.locator("#main-navigation").boundingBox()
              const bounds = await button.boundingBox()
              expect(bounds!.y + bounds!.height).toBeLessThan(bar!.y)
              await button.click({ trial: true })
            }
            if (process.env.DRAW_COST_SCREENSHOTS)
              await info.attach(`${point.unit}-loading`, {
                body: await box.screenshot({ animations: "disabled" }),
                contentType: "image/png",
              })

            reply.resolve()
            await expect(fee).toHaveText(localizedAmount)
            expect(await geometry(row)).toEqual(loading)
            await expect(button).toHaveAccessibleDescription(
              [
                message("Per draw", lang),
                price,
                message("+ Fee (no refund)", lang),
                localizedAmount,
              ].join(" "),
            )
            if (point.path === "/") {
              await expect(page.locator("#m-action .network-cost dd")).toHaveText(localizedAmount)
              const panelPrice = (await page.locator("#m-price b").textContent())! + " SOL"
              await expect(row.locator(".draw-cost-price")).toHaveText(panelPrice)
            }
            if (process.env.DRAW_COST_SCREENSHOTS)
              await info.attach(`${point.unit}-ready`, {
                body: await box.screenshot({ animations: "disabled" }),
                contentType: "image/png",
              })

            await open(page, point.path, query + "&fee=unavailable")
            if (point.path === "/") await revealBar(page)
            await expect(fee).toHaveText("—")
            expect(await geometry(row)).toEqual(loading)
            if (process.env.DRAW_COST_SCREENSHOTS)
              await info.attach(`${point.unit}-unavailable`, {
                body: await box.screenshot({ animations: "disabled" }),
                contentType: "image/png",
              })
          } finally {
            reply.resolve()
            await page.close()
          }
        }
      } finally {
        await context.close()
      }
    })

test("the short fee name of the version that returns rent fits a 360px screen", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 664 })
  for (const lang of ["en", "ja", "zh-CN", "ko"] as const)
    for (const { path, row } of locations) {
      await open(page, path, `lang=${lang}&purchase=ready&rent=returned`)
      if (path === "/") await revealBar(page)
      await expect(page.locator(`${row} .draw-cost-label`).last()).toHaveText(
        message("+ Fee (part returned)", lang),
      )
      expect((await geometry(page.locator(row))).textFits, `${lang} ${path}`).toBe(true)
    }
})

// One line needs 6px between the price and the name. English and Japanese lack it on the narrowest screens.
for (const [lang, width, lines] of [
  ["en", 320, 2],
  ["en", 333, 2],
  ["en", 334, 1],
  ["ja", 320, 2],
  ["ja", 322, 2],
  ["ja", 323, 1],
  ["zh-CN", 320, 1],
  ["ko", 320, 1],
] as const)
  test(`pack cards show the cost in ${lines} lines at ${width}px and keep their height (${lang})`, async ({
    browser,
  }, info) => {
    // On a phone the scroll bar takes no width from the page.
    const context = await browser.newContext({
      viewport: { width, height: 664 },
      isMobile: true,
      hasTouch: true,
    })
    const page = await context.newPage()
    const fonts = Promise.withResolvers<void>()
    await page.route(/\/fonts\/.*\.woff2$/, async (route) => {
      await fonts.promise
      await route.continue()
    })
    const expected = {
      card: lines === 2 ? 106 : 90,
      height: lines === 2 ? 36 : 20,
      buttonGap: 4,
      textFits: true,
    }
    try {
      for (const { path, row, unit, button } of [locations[1], locations[3]])
        for (const fee of ["loading", "unavailable", "ready"]) {
          const query = `lang=${lang}&purchase=ready&rent=returned${fee === "ready" ? "" : `&fee=${fee}`}`
          // The page counts as loaded only after its fonts.
          await page.goto(`${origin}${path}?${query}`, { waitUntil: "commit" })
          const shown = page.locator(`${row} .draw-cost-fee`)
          if (fee === "loading") await expect(shown.locator(".sk")).toBeVisible()
          else
            await expect(settled(shown)).toHaveText(fee === "ready" ? message(amount, lang) : "—")
          const measure = async () => ({
            card: (await page.locator(unit).boundingBox())!.height,
            ...(await geometry(page.locator(row))),
          })
          const state = `${path} ${fee}`
          await expect(page.locator(`${row} > .sr-only`)).toHaveCSS(
            "position",
            lines === 2 ? "static" : "absolute",
          )
          if (fee === "loading" && path === "/market")
            expect((await measure()).card, "before the fonts arrive").toBe(expected.card)
          fonts.resolve()
          await page.evaluate(() => document.fonts.ready)
          expect(await measure(), state).toEqual(expected)
          if (path === "/coins/51" && lines === 2) {
            const bar = await page.locator("#main-navigation").boundingBox()
            const bounds = await page.locator(button).boundingBox()
            expect(bounds!.y + bounds!.height, state).toBeLessThan(bar!.y)
          }
          if (process.env.DRAW_COST_SCREENSHOTS)
            await info.attach(`${unit}-${path.slice(1, 5)}-${fee}`, {
              body: await page.screenshot({ animations: "disabled" }),
              contentType: "image/png",
            })
        }
    } finally {
      fonts.resolve()
      await context.close()
    }
  })

for (const [width, side] of [
  [320, 224],
  [322, 224],
  [323, 240],
] as const)
  test(`the Japanese coin photo takes ${side}px at ${width}px when it fails, while it loads and when it shows`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 664 })
    const frame = page.locator("#coin-page .coin-photo")
    const photos = /\/images\/coins\/|\/inventory\//
    const release = Promise.withResolvers<void>()
    const url = `${origin}/coins/51?lang=ja&purchase=ready&rent=returned`
    // The failure comes first, because WebKit shows a photo it has read before without asking again.
    await page.route(photos, (route) => route.fulfill({ status: 404 }))
    await page.goto(url)
    await expect(frame).toHaveAttribute("data-photo", "failed")
    await expect(frame).toHaveCSS("height", `${side}px`)
    await page.unroute(photos)
    await page.route(photos, async (route) => {
      await release.promise
      await route.continue()
    })
    await page.goto(url, { waitUntil: "commit" })
    await expect(frame).toHaveAttribute("data-photo", "pending")
    await expect(frame).toHaveCSS("height", `${side}px`)
    release.resolve()
    await expect(frame).toHaveAttribute("data-photo", "ready")
    await expect(frame).toHaveCSS("height", `${side}px`)
    await expect(frame.locator("img")).toHaveCSS("width", `${side}px`)
  })

test("fees keep one refund policy when the menu opens another page", async ({ page }) => {
  await open(page, "/coins/51", "lang=en&purchase=ready&rent=returned")
  // The menu keeps the document, and the address it opens no longer names the policy.
  for (const { path, row } of [locations[1], locations[2], locations[0]]) {
    await page.locator(`#main-navigation a[data-locale-path="${path}"]`).click()
    await page.waitForURL((url) => url.pathname === path)
    await expect(page.locator(`${row} .draw-cost-label`).last()).toHaveText("+ Fee (part returned)")
  }
  await expect(page.locator("#m-action .network-cost dt")).toHaveText(
    "+ Network costs (account rent is returned later)",
  )
})

test("the price row shares one rent request across page loads until it expires", async ({
  page,
}) => {
  let rentReads = 0
  await page.route("**/api/design-rpc?*", (route) => {
    const { method, id, params } = route.request().postDataJSON()
    if (method !== rentMethod) return route.continue()
    rentReads++
    return route.fulfill({
      json: { jsonrpc: "2.0", id, result: (Number(params[0]) + 128) * rentPerByte },
    })
  })
  for (const { path, row } of locations.slice(1)) {
    await open(page, path, "lang=en&purchase=ready&fee=loading")
    await expect(settled(page.locator(`${row} .draw-cost-fee`))).toHaveText(amount)
    expect(rentReads).toBe(1)
  }
  await open(page, "/", "lang=en&purchase=ready&fee=loading")
  await expect(settled(page.locator("#m-action .network-cost dd"))).toHaveText(amount)
  expect(rentReads).toBe(1)
  await page.clock.setFixedTime(Date.now() + 61_000)
  await open(page, "/market", "lang=en&purchase=ready&fee=loading")
  await expect(settled(page.locator("#market-draw-cost .draw-cost-fee"))).toHaveText(amount)
  expect(rentReads).toBe(2)
})

for (const { path, row } of locations.slice(1))
  test(`the ${path} price row retries a failed RPC read only when visible`, async ({ page }) => {
    await page.clock.install()
    await page.addInitScript(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: true })
    })
    const limit = path === "/market"
    let rentReads = 0
    await page.route("**/api/design-rpc?*", (route) => {
      const { method, id, params } = route.request().postDataJSON()
      if (method !== rentMethod) return route.continue()
      rentReads++
      if (limit && rentReads === 1)
        return route.fulfill({ status: 429, headers: { "Retry-After": "45" } })
      if (rentReads === 1 || (path === "/coins/51" && rentReads === 2))
        return route.fulfill({ status: 503 })
      return route.fulfill({
        json: { jsonrpc: "2.0", id, result: (Number(params[0]) + 128) * rentPerByte },
      })
    })
    await open(page, path, "lang=en&purchase=ready")
    const fee = page.locator(`${row} .draw-cost-fee`)
    const show = (hidden: boolean) =>
      page.evaluate((value) => {
        Object.defineProperty(document, "hidden", { configurable: true, value })
        document.dispatchEvent(new Event("visibilitychange"))
      }, hidden)
    await expect(fee).toHaveText("—")
    const height = (await page.locator(row).boundingBox())!.height
    await show(false)
    await page.clock.fastForward(limit ? 43_000 : 3_000)
    expect(rentReads).toBe(1)
    await show(true)
    await page.clock.fastForward(3_000)
    expect(rentReads).toBe(1)
    await show(false)
    await expect.poll(() => rentReads).toBe(2)
    const button = page.locator(`[aria-describedby="${row.slice(1)}"]`)
    if (path === "/coins/51") {
      await expect(fee).toHaveText("—")
      await expect(button).not.toHaveAttribute("aria-disabled")
      // The second wait is twice the first.
      await page.clock.fastForward(8_000)
      expect(rentReads).toBe(2)
      await page.clock.fastForward(3_000)
      await expect.poll(() => rentReads).toBe(3)
    }
    await expect(fee).toHaveText(amount)
    await expect(button).not.toHaveAttribute("aria-disabled")
    await page.clock.fastForward(60_000)
    expect(rentReads).toBe(path === "/coins/51" ? 3 : 2)
    expect((await page.locator(row).boundingBox())!.height).toBe(height)
  })
