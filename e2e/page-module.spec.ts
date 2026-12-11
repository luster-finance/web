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
  const departing: string[] = []
  page.on("console", (message) => {
    if (message.text().startsWith("departing ")) departing.push(message.text())
  })
  await page.addInitScript((guidance) => {
    if (window !== top) return
    addEventListener("pagehide", () => {
      const alert = [...document.querySelectorAll('[role="alert"]')].some((el) =>
        el.textContent?.includes(guidance),
      )
      console.debug("departing", location.pathname, alert)
    })
  }, guidance)
  await openWhileLoading(page, "/coins/10", chunk("coin-page"))
  await openWhileLoading(page, "/profile", chunk("profile"))
  await page.goto("/?lang=en")
  await expect(page.locator("#m-action button")).toBeEnabled()
  expect({ errors, departing }).toEqual({
    errors: [],
    departing: ["departing /coins/10 false", "departing /profile false"],
  })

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
  const errors = moduleErrors(page)
  await page.route("**" + file, (route) => route.fulfill({ status: 503, body: "" }), { times: 1 })
  await page.goBack()
  await expect(page.getByRole("alert").filter({ hasText: guidance })).toBeVisible()
  expect(errors).toHaveLength(1)
  await page.reload()
  await expect(page.locator("#p-wallet").getByRole("button", { name: "Sign in" })).toBeVisible()
})
