import { expect, test } from "@playwright/test"

const origin = process.env.FIXED_CHECKOUT_PREVIEW_URL
const scenarios = "/?review=single-signature"

test.skip(!origin, "Staged read-only LUS-127 Worker URL is required")

test("one simulated approval, reload, and delivery keep the same purchase", async ({ page }) => {
  await page.goto(origin + scenarios)
  const purchase = page.locator("#m-action").getByRole("button", { name: "Draw now", exact: true })
  await expect(page.locator("#m-price")).toHaveText(/0\.00012\s*SOL/)
  await expect(page.locator("#draw-bar button")).toHaveText("Draw now")
  await purchase.click()
  const confirmation = page.getByRole("dialog", { name: "Simulated wallet approval" })
  await expect(confirmation.getByText("0.00012 SOL", { exact: false })).toBeVisible()
  await confirmation.getByRole("button", { name: "Cancel" }).click()
  await expect(page.getByRole("alert")).toHaveText("Signature cancelled. Nothing was sent.")
  await expect(page.getByTestId("fixed-ticket")).toHaveCount(0)
  await purchase.click()
  await confirmation.getByRole("button", { name: "Approve once" }).click()
  const ticket = page.getByTestId("fixed-ticket")
  await expect(ticket).toBeAttached()
  const original = await ticket.getAttribute("data-ticket")
  const machine = page.locator("#m-action")
  await expect(machine.getByRole("status")).toHaveText("Purchase confirmed. Waiting for your coin.")
  await expect(machine.getByRole("button")).toHaveCount(0)
  await expect(machine.getByText("Proof", { exact: true })).toBeVisible()
  await expect(ticket).toBeHidden()
  await page.reload()
  await expect(ticket).toHaveAttribute("data-ticket", original!)
  await page
    .getByRole("dialog", { name: "Open your pack" })
    .getByRole("button", { name: "Open", exact: true })
    .click()
  const result = page.getByRole("dialog", { name: "Korvia Owl" })
  await expect(result.getByText("Coin received", { exact: true })).toBeVisible()
  await expect(result.getByText("Transfer", { exact: false })).toBeHidden()
  await result.getByText("Proof", { exact: true }).click()
  await expect(result.getByText("Transfer", { exact: false })).toBeVisible()
  await expect(confirmation).toHaveCount(0)
  await expect(ticket).toHaveAttribute("data-ticket", original!)
})

test("refund waits for finalized claim; the recorded ORAO result keeps its proof", async ({
  page,
}) => {
  await page.goto(origin + scenarios + "&case=refund")
  await page.locator("#m-action").getByRole("button", { name: "Draw now", exact: true }).click()
  await page.getByRole("button", { name: "Approve once" }).click()
  const ticket = page.getByTestId("fixed-ticket")
  await expect(ticket).toBeAttached()
  const original = await ticket.getAttribute("data-ticket")
  await expect(page.getByText("Purchase expired. Refund is available.")).toBeVisible()
  await expect(
    page.getByText("Refund confirmed. Waiting for the principal to return."),
  ).toBeVisible()
  await page.reload()
  await expect(ticket).toHaveAttribute("data-ticket", original!)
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

test("automatic refund recovery clears the alert and keeps the same ticket", async ({ page }) => {
  await page.goto(origin + scenarios + "&case=refund")
  const machine = page.locator("#m-action")
  const confirmation = page.getByRole("dialog", { name: "Simulated wallet approval" })
  await machine.getByRole("button", { name: "Draw now", exact: true }).click()
  await confirmation.getByRole("button", { name: "Approve once" }).click()
  const ticket = page.getByTestId("fixed-ticket")
  await expect(ticket).toBeAttached()
  const original = await ticket.getAttribute("data-ticket")
  await expect(
    machine.getByText("Refund confirmed. Waiting for the principal to return."),
  ).toBeVisible()

  await page.evaluate((id) => {
    const getItem = Reflect.get(Storage.prototype, "getItem") as Storage["getItem"]
    Storage.prototype.getItem = function (key) {
      if (key === `luster-pr-preview:fixed-checkout:${id}`) {
        Storage.prototype.getItem = getItem
        throw new Error("Temporary ticket read failure")
      }
      return getItem.call(this, key)
    }
  }, original)

  const alert = machine.getByRole("alert")
  await expect(alert).toHaveText(
    "The purchase could not be checked. Try again to check the same draw.",
  )
  await expect(ticket).toHaveAttribute("data-ticket", original!)
  await expect(machine.getByRole("button", { name: "Try again" })).toBeVisible()
  await expect(machine.getByText("Principal returned.", { exact: true })).toBeVisible()
  await expect(machine.getByRole("button", { name: "Try again" })).toHaveCount(0)
  await expect(alert).toHaveCount(0, { timeout: 4000 })
  await expect(ticket).toHaveAttribute("data-ticket", original!)
  await expect(confirmation).toHaveCount(0)
})
