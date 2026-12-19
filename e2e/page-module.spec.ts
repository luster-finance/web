import { readFileSync } from "node:fs"

import { expect, test, type Page } from "@playwright/test"
import type { Manifest } from "vite"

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
  await page.route("**" + file, (route) => route.fulfill({ status: 503, body: "" }), { times: 1 })
  await page.goBack()
  await expect(page.getByRole("alert").filter({ hasText: guidance })).toBeVisible()
  expect(errors).toHaveLength(1)
  await page.reload()
  await expect(page.locator("#p-wallet").getByRole("button", { name: "Sign in" })).toBeVisible()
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
