import { readFileSync } from "node:fs"

import { expect, test, type Page } from "@playwright/test"
import type { Manifest } from "vite"

test.describe.configure({ timeout: 20_000 })

const guidance = "This page could not load. Reload it; the site may be updating."

function chunk(name: "market" | "profile") {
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

test("leaving Market and Profile during a module load stays quiet, and Back restores the controls", async ({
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
  await openWhileLoading(page, "/", chunk("market"))
  await openWhileLoading(page, "/profile", chunk("profile"))
  await page.goto("/?lang=en")
  await expect(page.getByRole("heading", { name: "Prize pool", exact: true })).toBeVisible()
  expect({ errors, alerts }).toEqual({ errors: [], alerts: [] })

  await page.goBack()
  await expect(page.locator("#p-wallet").getByRole("button", { name: "Sign in" })).toBeVisible()
  await page.goBack()
  await page.locator('.prize[data-serial="1"]').click()
  const proof = page.getByRole("dialog", { name: "Theron Owl" }).getByRole("tab", { name: "Proof" })
  await proof.click()
  await expect(proof).toHaveAttribute("aria-selected", "true")
})

test("a failed module on returning to Profile logs the error and explains how to recover", async ({
  page,
}) => {
  const file = chunk("profile")
  await openWhileLoading(page, "/profile", file)
  await page.goto("/?lang=en")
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

test("Recent pulls finishes when its response fails while inventory is still loading", async ({
  page,
}) => {
  await page.route("**/api/inventory?*", () => {})
  await page.route("**/api/events?*", (route) => route.fulfill({ status: 503, body: "" }))
  await page.goto("/?lang=en", { waitUntil: "domcontentloaded" })
  await expect(page.locator("#m-recent")).toContainText("Recent pulls unavailable.", {
    timeout: 4000,
  })
})
