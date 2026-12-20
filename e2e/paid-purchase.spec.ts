import { execFileSync } from "node:child_process"

import { expect, test, type Page } from "@playwright/test"

import type { browserPaidPurchase } from "../src/gacha/paid-purchase"
import proof from "../tests/fixtures/ecvrf-localnet-proof.json" with { type: "json" }

const origin = "http://localhost:4178"
const { admission, settlement } = proof
const scope = {
  genesis: "fixture-localnet",
  program: admission.program,
  deployment: admission.deployment,
  pool: admission.pool,
  buyer: admission.buyer,
}

async function openPurchase(page: Page) {
  await page.goto(origin)
  await page.evaluate(
    async ({ scope, admission, settlement }) => {
      const source = "/paid-purchase.js"
      const client: { browserPaidPurchase: typeof browserPaidPurchase } = await import(source)
      const payment = { currency: admission.currency, amount: admission.amount }
      const flow = client.browserPaidPurchase(scope, {
        active: () => true,
        ticket: () => admission.ticket,
        async read(target) {
          const { status } = (await (await fetch("/state")).json()) as {
            status: "absent" | "pending" | "delivered"
          }
          if (status === "absent") return { status }
          if (status === "pending") return { status }
          return { status, admission: { ...admission, nonce: target.nonce }, settlement }
        },
        async signPurchase(_target, shown) {
          const decision = Promise.withResolvers<boolean>()
          const approve = document.querySelector<HTMLButtonElement>("#approve")!
          const cancel = document.querySelector<HTMLButtonElement>("#cancel")!
          const price = document.querySelector<HTMLElement>("#price")!
          price.textContent = `Approve payment of ${shown.amount} base units`
          approve.hidden = cancel.hidden = false
          approve.onclick = () => decision.resolve(true)
          cancel.onclick = () => decision.resolve(false)
          const accepted = await decision.promise
          price.textContent = ""
          approve.hidden = cancel.hidden = true
          if (!accepted) throw new Error("Wallet cancelled")
          return {
            signature: admission.signature,
            lastValidBlockHeight: 500,
            async broadcast() {
              await fetch("/submit", { method: "POST" })
            },
          }
        },
      })
      const status = document.querySelector<HTMLElement>("#status")!
      async function show(result: ReturnType<typeof flow.resume>) {
        try {
          const outcome = await result
          status.textContent =
            outcome?.status === "delivered"
              ? `Delivered ${outcome.settlement.asset}`
              : (outcome?.status ?? "Ready")
        } catch (error) {
          status.textContent = String(error)
        }
      }
      document.querySelector<HTMLButtonElement>("#purchase")!.onclick = () =>
        void show(flow.purchase(payment))
      await show(flow.resume())
    },
    { scope, admission, settlement },
  )
}

test("one purchase approval survives tab contention and lost RPC response in Chromium", async ({
  context,
  page,
}) => {
  const bundle = execFileSync(
    "bun",
    ["build", "src/gacha/paid-purchase.ts", "--target=browser", "--format=esm"],
    { encoding: "utf8" },
  )
  let state = "absent"
  let submissions = 0
  await context.route(`${origin}/**`, (route) => {
    switch (new URL(route.request().url()).pathname) {
      case "/paid-purchase.js":
        return route.fulfill({ body: bundle, contentType: "text/javascript" })
      case "/state":
        return route.fulfill({ json: { status: state } })
      case "/submit":
        submissions++
        state = "pending"
        return route.abort("connectionreset")
      default:
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><button id="purchase">Purchase</button>
            <p id="price"></p><button id="approve" hidden>Approve</button>
            <button id="cancel" hidden>Cancel</button><p id="status" role="status"></p>`,
        })
    }
  })
  await openPurchase(page)
  await page.getByRole("button", { name: "Purchase" }).click()
  await expect(page.getByText(`Approve payment of ${admission.amount} base units`)).toBeVisible()
  await page.getByRole("button", { name: "Cancel" }).click()
  await expect(page.getByRole("status")).toHaveText(/Wallet cancelled/)
  expect(submissions).toBe(0)

  await page.getByRole("button", { name: "Purchase" }).click()
  await expect(page.getByRole("button", { name: "Approve" })).toBeVisible()
  const second = await context.newPage()
  await openPurchase(second)
  await second.getByRole("button", { name: "Purchase" }).click()
  await expect(second.getByRole("status")).toHaveText(/already running/)
  await expect(second.getByRole("button", { name: "Approve" })).toBeHidden()
  await page.getByRole("button", { name: "Approve" }).click()
  await expect(page.getByRole("status")).toHaveText(/Failed to fetch/)
  expect(submissions).toBe(1)

  await openPurchase(page)
  await expect(page.getByRole("status")).toHaveText("pending")
  await page.getByRole("button", { name: "Purchase" }).click()
  await expect(page.getByRole("button", { name: "Approve" })).toBeHidden()
  state = "delivered"
  await openPurchase(page)
  await expect(page.getByRole("status")).toHaveText(`Delivered ${settlement.asset}`)
  expect(submissions).toBe(1)
})
