import { readFileSync } from "node:fs"

import { expect, type Page, type Route } from "@playwright/test"
import type { Manifest } from "vite"

import { test } from "./test"

const guidance = "This page could not load. Reload it; the site may be updating."

function chunk(name: "coin-page" | "profile") {
  const manifest: Manifest = JSON.parse(readFileSync("dist/client/.vite/manifest.json", "utf8"))
  return "/" + manifest[`src/edition/${name}.ts`].file
}

function moduleErrors(page: Page) {
  const errors: string[] = []
  page.on("console", (message) => {
    if (
      message.type() === "error" &&
      /module script|dynamically imported module/i.test(message.text())
    )
      errors.push(message.text())
  })
  return errors
}

async function openWhileLoading(page: Page, path: string, file: string) {
  // Leave the real import in flight. The browser itself cancels it on the next navigation.
  await page.route("**" + file, () => {}, { times: 1 })
  await Promise.all([
    page.waitForRequest((request) => new URL(request.url()).pathname === file),
    page.goto(path + "?lang=en", { waitUntil: "domcontentloaded" }),
  ])
}

test("leaving coin and Profile during a module load stays quiet, and Back restores the controls", async ({
  page,
}) => {
  const errors = moduleErrors(page)
  const alerts: string[] = []
  page.on("console", (message) => {
    if (message.text().startsWith("page module alert ")) alerts.push(message.text())
  })
  await page.addInitScript((guidance) => {
    if (window !== top) return
    new MutationObserver(() => {
      const alert = [...document.querySelectorAll('[role="alert"]')].some((el) =>
        el.textContent?.includes(guidance),
      )
      if (alert) console.debug("page module alert " + location.pathname)
    }).observe(document, { childList: true, subtree: true })
  }, guidance)
  await openWhileLoading(page, "/coins/10", chunk("coin-page"))
  await openWhileLoading(page, "/profile", chunk("profile"))
  await page.goto("/?lang=en")
  await expect(page.locator("#m-action button")).toBeEnabled()
  expect({ errors, alerts }).toEqual({ errors: [], alerts: [] })

  await page.goBack()
  await expect(page.locator("#p-wallet").getByRole("button", { name: "Sign in" })).toBeVisible()
  await page.goBack()
  const proof = page.getByRole("tab", { name: "Proof" })
  await proof.click()
  await expect(proof).toHaveAttribute("aria-selected", "true")
})

for (const locale of ["en", "ja"] as const)
  for (const held of ["focus", "press"] as const)
    test(`the coin module takes over a tab that holds the ${held}, and the page keeps its size (${locale})`, async ({
      page,
    }) => {
      const errors: string[] = []
      page.on("pageerror", (error) => errors.push(error.message))
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text())
      })
      const file = chunk("coin-page")
      const release = Promise.withResolvers<void>()
      await page.route("**" + file, async (route) => {
        await release.promise
        await route.continue()
      })
      await page.goto("/coins/10?lang=" + locale, { waitUntil: "domcontentloaded" })
      // WebKit can leave this promise open while the module's request is held.
      await page.evaluate(() =>
        Promise.race([document.fonts.ready, new Promise((resolve) => setTimeout(resolve, 1500))]),
      )
      const proof = page.getByRole("tab").nth(1)
      await expect(proof).toHaveAttribute("aria-disabled", "true")
      await proof.scrollIntoViewIfNeeded()
      const sizes = () =>
        page.evaluate(() =>
          ["html", ".tabs-row", ".coin-panel", ".coin-info"].map((selector) => {
            const { height } = document.querySelector(selector)!.getBoundingClientRect()
            return Math.round(height * 10) / 10
          }),
        )
      const before = await sizes()
      if (held === "focus") await proof.focus()
      else {
        const { x, y, width, height } = (await proof.boundingBox())!
        await page.mouse.move(x + width / 2, y + height / 2)
        await page.mouse.down()
      }
      release.resolve()
      await expect(page.locator("#coin-page .chart-line")).toBeVisible()
      await expect(proof).not.toHaveAttribute("aria-disabled")
      expect(await sizes()).toEqual(before)
      if (held === "focus") {
        await expect(proof).toBeFocused()
        await page.keyboard.press("Enter")
      } else await page.mouse.up()
      await expect(proof).toHaveAttribute("aria-selected", "true")
      expect(errors).toEqual([])
    })

test("a failed module on returning to Profile logs the error and explains how to recover", async ({
  page,
}) => {
  const file = chunk("profile")
  await openWhileLoading(page, "/profile", file)
  await page.goto("/?lang=en")
  // Gacha warms the menu in idle time after it loads. Leaving while those imports are in flight makes WebKit
  // report each cancelled one; this test counts only the returning page's error.
  await page.waitForLoadState("networkidle")
  const errors = moduleErrors(page)
  // Both the preload and the import see the outage. Restore the file before retrying.
  const unavailable = (route: Route) => route.fulfill({ status: 503, body: "" })
  await page.route("**" + file, unavailable)
  await page.goBack()
  const recoveryAlert = page.getByRole("alert").filter({ hasText: guidance })
  await expect(recoveryAlert).toBeVisible()
  expect(errors).toHaveLength(1)
  await page.unroute("**" + file, unavailable)
  await page.reload()
  await page.locator("#p-wallet").getByRole("button", { name: "Sign in" }).click({ trial: true })
  await expect(recoveryAlert).toBeHidden()
})

test("a navigation without a replacement document reports the interrupted load on the page that stayed", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "webkit", "WebKit cancels the import on this navigation")
  const errors = moduleErrors(page)
  await openWhileLoading(page, "/profile", chunk("profile"))
  await page.route("**/no-content", (route) => route.fulfill({ status: 204 }))
  await page.evaluate(() => location.assign("/no-content"))
  await expect(page.getByRole("alert").filter({ hasText: guidance })).toBeVisible()
  await expect(page).toHaveURL(/\/profile\?lang=en$/)
  expect(errors).toHaveLength(1)
})
