import { chromium, expect } from "@playwright/test"
import { writeFile } from "node:fs/promises"

const [origin, market, out] = process.argv.slice(2)
if (!origin || !market || !out) throw new Error("Usage: nav.ts <origin> <market path> <result.json>")
const browser = await chromium.launch()
const evidence = []
for (const width of [1440, 390]) {
  const context = await browser.newContext({ locale: "en-US", viewport: { width, height: width === 390 ? 844 : 900 }, isMobile: width === 390, hasTouch: width === 390 })
  const page = await context.newPage()
  const console = [], badResponses = [], outside = [], writes = []
  page.on("console", msg => { if (["warning", "error"].includes(msg.type())) console.push(msg.text()) })
  page.on("pageerror", error => console.push(error.message))
  page.on("response", response => { if (response.status() >= 400) badResponses.push(response.url()) })
  page.on("request", request => {
    if (new URL(request.url()).origin !== origin) outside.push(request.url())
    if (request.method() !== "GET" && request.method() !== "HEAD") writes.push(request.url())
  })
  const initial = await page.goto(origin + market + "?lang=en", { waitUntil: "networkidle" })
  expect(initial?.ok()).toBe(true)
  const nav = page.getByRole("navigation", { name: "Main" })
  const initialHeading = await page.getByRole("heading", { level: 1 }).innerText()
  if (!(await nav.isVisible())) await page.getByRole("button", { name: "Menu", exact: true }).click()
  await nav.getByRole("link", { name: "Profile" }).click()
  await expect(page).toHaveURL(origin + "/profile?lang=en")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Profile")
  await expect(page.getByText("Not signed in", { exact: true })).toBeVisible()
  await page.waitForLoadState("networkidle")
  const profileUrl = page.url()
  if (!(await nav.isVisible())) await page.getByRole("button", { name: "Menu", exact: true }).click()
  await nav.getByRole("link", { name: "Market" }).click()
  await expect(page).toHaveURL(origin + market + "?lang=en")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(initialHeading)
  await page.waitForLoadState("networkidle")
  for (const failures of [console, badResponses, outside, writes]) expect(failures).toEqual([])
  evidence.push({ width, from: origin + market + "?lang=en", profileUrl, returned: page.url(), initialHeading, console, badResponses, outside, writes })
  await context.close()
}
await browser.close()
await writeFile(out, JSON.stringify(evidence, null, 2) + "\n")
