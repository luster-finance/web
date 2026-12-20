import { expect, test } from "@playwright/test"

const origin = process.env.FIXED_CHECKOUT_PREVIEW_URL
const scenarios = "/?review=single-signature&lang=en"

test.skip(!origin, "Staged read-only LUS-127 Worker URL is required")

test("one simulated approval, reload, and delivery keep the same purchase", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 844 })
  await page.goto(origin + scenarios)
  const purchase = page.locator("#m-action").getByRole("button", { name: "Draw now", exact: true })
  await expect(page.locator("#m-price")).toHaveText(/0\.00012\s*SOL/)
  await expect(page.locator("#draw-bar button")).toHaveText("Draw now")
  await purchase.click()
  const confirmation = page.getByRole("dialog", { name: "Simulated wallet approval" })
  const machine = page.locator("#m-action")
  const progress = machine.getByRole("button", { name: "Checking purchase…" })
  await expect(confirmation.getByText("0.00012 SOL", { exact: false })).toBeVisible()
  await expect(progress).toBeDisabled()
  await expect(progress.locator(".spinner")).toBeVisible()
  await confirmation.getByRole("button", { name: "Cancel" }).click()
  await expect(page.getByRole("alert")).toHaveText("Signature cancelled. Nothing was sent.")
  await expect(page.getByTestId("fixed-ticket")).toHaveCount(0)
  await purchase.click()
  await confirmation.getByRole("button", { name: "Approve once" }).click()
  const ticket = page.getByTestId("fixed-ticket")
  await expect(ticket).toBeAttached()
  const original = await ticket.getAttribute("data-ticket")
  const status = machine.getByRole("status")
  await expect(status).toHaveText("Purchase confirmed. Waiting for your coin.")
  const wordsInLastLine = await status.evaluate((element) => {
    const text = element.firstChild!
    const range = document.createRange()
    const rows = new Map<number, number>()
    for (const word of text.textContent!.matchAll(/\S+/g)) {
      range.setStart(text, word.index)
      range.setEnd(text, word.index + word[0].length)
      const row = range.getBoundingClientRect().top
      rows.set(row, (rows.get(row) ?? 0) + 1)
    }
    return [...rows.values()].at(-1)
  })
  expect(wordsInLastLine).toBeGreaterThan(1)
  await expect(progress).toBeDisabled()
  await expect(progress.locator(".spinner")).toBeVisible()
  await expect(machine.getByText("Proof", { exact: true })).toBeVisible()
  await expect(ticket).toBeHidden()
  await page.reload()
  await expect(ticket).toHaveAttribute("data-ticket", original!)
  await page
    .getByRole("dialog", { name: "Open your pack" })
    .getByRole("button", { name: "Open", exact: true })
    .click()
  const result = page.getByRole("dialog", { name: "Korvia Owl" })
  await expect(result.getByText("Coin received.", { exact: true })).toBeVisible()
  await expect(result.locator(".result-tier")).toContainText("1/100")
  await expect(result.locator(".prize-value")).toContainText("demo value")
  await expect(result.getByRole("link", { name: "Your coins" })).toBeVisible()
  await expect(result.getByText("Transfer", { exact: false })).toBeHidden()
  await result.getByText("Proof", { exact: true }).click()
  await expect(result.getByText("Transfer", { exact: false })).toBeVisible()
  await expect(confirmation).toHaveCount(0)
  await expect(ticket).toHaveAttribute("data-ticket", original!)

  const paidTickets = () =>
    page.evaluate(() =>
      Object.keys(localStorage).filter((key) =>
        key.startsWith("luster-pr-preview:fixed-checkout:"),
      ),
    )
  const firstPayment = await paidTickets()
  expect(firstPayment).toHaveLength(1)
  await result.getByRole("button", { name: "Draw again", exact: true }).click()
  await expect(confirmation).toBeVisible()
  expect(await paidTickets()).toEqual(firstPayment)
  await confirmation.getByRole("button", { name: "Cancel" }).click()
  await expect(page.getByRole("alert")).toHaveText("Signature cancelled. Nothing was sent.")
  expect(await paidTickets()).toEqual(firstPayment)
  await purchase.click()
  await expect(confirmation).toBeVisible()
  expect(await paidTickets()).toEqual(firstPayment)
  await confirmation.getByRole("button", { name: "Approve once" }).click()
  await expect(ticket).toBeAttached()
  const second = await ticket.getAttribute("data-ticket")
  expect(second).not.toBe(original)
  expect(await paidTickets()).toHaveLength(2)
})

test("Japanese checkout keeps the draw control in place and localizes the delivery", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 844 })
  await page.goto(origin + scenarios.replace("lang=en", "lang=ja"))
  const machine = page.locator("#m-action")
  await expect(page.locator("#m-price")).toHaveText(/0\.00012\s*SOL/)
  const draw = machine.getByRole("button", { name: "今すぐ引く", exact: true })
  const start = await draw.boundingBox()
  await draw.click()
  const confirmation = page.getByRole("dialog", { name: "Simulated wallet approval" })
  const waiting = machine.getByRole("button", { name: "購入を確認中…", exact: true })
  await expect(waiting).toBeDisabled()
  await expect(waiting.locator(".spinner")).toBeVisible()
  expect((await waiting.boundingBox())?.height).toBe(start?.height)
  await confirmation.getByRole("button", { name: "Approve once" }).click()
  await expect(machine.getByRole("status")).toHaveText(
    "購入が確定しました。コインの受け取りをお待ちください。",
  )
  await page
    .getByRole("dialog", { name: "パック開封" })
    .getByRole("button", { name: "開封する", exact: true })
    .click()
  const result = page.locator("dialog[open]").filter({ has: page.locator(".result-card") })
  await expect(result.getByText("コインを受け取りました。", { exact: true })).toBeVisible()
  await expect(result.getByRole("button", { name: "もう一度引く", exact: true })).toBeVisible()
  await expect(result.locator(".result-tier")).toContainText("1/100")
})

test("Japanese refund confirms the return of the principal", async ({ page }) => {
  await page.goto(origin + scenarios.replace("lang=en", "lang=ja") + "&case=refund")
  await expect(page.locator("#m-price")).toHaveText(/0\.00012\s*SOL/)
  const machine = page.locator("#m-action")
  await machine.getByRole("button", { name: "今すぐ引く", exact: true }).click()
  await page.getByRole("button", { name: "Approve once" }).click()
  await expect(machine.getByRole("status")).toHaveText("抽選の期限が切れました。返金できます。")
  await expect(machine.getByRole("status")).toHaveText("元本が返却されました。")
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
