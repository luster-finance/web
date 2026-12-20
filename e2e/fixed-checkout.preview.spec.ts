import { expect, test } from "@playwright/test"

const origin = process.env.FIXED_CHECKOUT_PREVIEW_URL
const scenarios = "/?review=single-signature"

test.skip(!origin, "Staged read-only LUS-127 Worker URL is required")

test("one simulated approval, reload, and delivery keep the same purchase", async ({ page }) => {
  await page.goto(origin + scenarios)
  const purchase = page
    .locator("#m-action")
    .getByRole("button", { name: "Buy draw for 0.00012 SOL" })
  await purchase.click()
  const confirmation = page.getByRole("dialog", { name: "Simulated wallet approval" })
  await expect(confirmation.getByText("0.00012 SOL", { exact: false })).toBeVisible()
  await confirmation.getByRole("button", { name: "Cancel" }).click()
  await expect(page.getByRole("alert")).toHaveText("Signature cancelled. Nothing was sent.")
  await expect(page.getByTestId("fixed-ticket")).toHaveCount(0)
  await purchase.click()
  await confirmation.getByRole("button", { name: "Approve once" }).click()
  const ticket = page.getByTestId("fixed-ticket")
  await expect(ticket).toBeVisible()
  const original = await ticket.textContent()
  await page.reload()
  await expect(ticket).toHaveText(original!)
  await page
    .getByRole("dialog", { name: "Open your pack" })
    .getByRole("button", { name: "Open", exact: true })
    .click()
  const result = page.getByRole("dialog", { name: "Korvia Owl" })
  await expect(result.getByText("Coin received", { exact: true })).toBeVisible()
  await expect(confirmation).toHaveCount(0)
  await expect(ticket).toHaveText(original!)
})

test("refund waits for finalized claim; the recorded ORAO result keeps its proof", async ({
  page,
}) => {
  await page.goto(origin + scenarios + "&case=refund")
  await page.locator("#m-action").getByRole("button", { name: "Buy draw for 0.00012 SOL" }).click()
  await page.getByRole("button", { name: "Approve once" }).click()
  const ticket = page.getByTestId("fixed-ticket")
  await expect(ticket).toBeVisible()
  const original = await ticket.textContent()
  await expect(page.getByText("Purchase expired. Refund is available.")).toBeVisible()
  await expect(
    page.getByText("Refund confirmed. Waiting for the principal to return."),
  ).toBeVisible()
  await page.reload()
  await expect(ticket).toHaveText(original!)
  await expect(page.getByText("Principal returned.", { exact: true })).toBeVisible()
  await expect(page.getByRole("dialog", { name: "Simulated wallet approval" })).toHaveCount(0)

  await page.goto(origin + scenarios + "&case=legacy&phase=queued")
  await expect(
    page.locator("#m-action").getByRole("button", { name: "Your draw is in the queue." }),
  ).toBeDisabled()
  await page.goto(origin + scenarios + "&case=legacy")
  await page
    .getByRole("dialog", { name: "Open your pack" })
    .getByRole("button", { name: "Open", exact: true })
    .click()
  const result = page.getByRole("dialog", { name: "Korvia Owl" })
  await expect(result).toBeVisible()
  await result.getByText("Proof", { exact: true }).click()
  await expect(result.getByText("Selection replayed from ORAO:", { exact: false })).toBeVisible()
  await expect(result.getByRole("link", { name: /4B8v/ })).toBeVisible()
  await expect(result.getByRole("button", { name: /refund/i })).toHaveCount(0)
})
