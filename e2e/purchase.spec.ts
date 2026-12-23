// The built site with a wallet, a chain and a quote service the test controls. The page, the SDK and the saved
// record are the real ones, so this follows a purchase the way a buyer does.
import { expect, test, type Page } from "@playwright/test"

import { balanceForDraw } from "../src/edition/draw-balance"
import { aboutSol, sol } from "../src/gacha/purchase-view"
import { price, RENT_PER_BYTE, serve } from "./draw-chain"
import { savedPurchase, savePurchases } from "./saved-purchase"

const action = (page: Page) => page.locator("#m-action")
const button = (page: Page) => action(page).getByRole("button")
/** The buyer's transaction, which every state after the signature links to. */
const transaction = (page: Page) =>
  action(page).locator('.status a[href*="explorer.solana.com/tx/"]')
const description = (page: Page) => action(page).locator(".status")

/** Presses at once. The page also reads on its own, and may already have the answer the press would bring. */
const press = (page: Page) => button(page).dispatchEvent("click")

async function connect(page: Page) {
  await page.goto("/?lang=en&signer=injected")
  await page.locator(".account button").click()
  await expect(page.locator(".account-trigger")).toBeVisible()
  await expect(action(page).locator(".network-cost .sk")).toHaveCount(0)
}

test("one approval buys one coin, for the price on the page", async ({ page }) => {
  const { chain, signed, control } = await serve(page)
  await connect(page)
  await expect(page.locator("#m-price")).toHaveText(sol(price))
  await expect(action(page).locator(".network-cost dd")).toHaveText(
    aboutSol((381 + 505 + 2 * 128) * RENT_PER_BYTE + 10_000),
  )
  await button(page).click()
  await expect(button(page)).toHaveText("Drawing your coin…")
  await expect(transaction(page)).toHaveCount(1)
  expect(control.quoted).toEqual([BigInt(price)])
  expect(signed).toHaveLength(1)
  expect(chain.calls.sent).toBe(1)

  // The buyer leaves while the draw runs. The next visit follows the same purchase.
  await page.reload()
  await page.locator(".account button").click()
  await expect(button(page)).toHaveText("Drawing your coin…")
  await chain.settle()
  await page
    .getByRole("dialog", { name: "Open your pack" })
    .getByRole("button", { name: "Skip" })
    .click()
  const result = page.getByRole("dialog").filter({ has: page.locator(".result-card") })
  await result.getByText("Proof", { exact: true }).click()
  await expect(result.locator(".draw-checks .ok").first()).toHaveText(
    /Draw calculation verified with Luster’s proof/,
  )
  await expect(result).toContainText("1/100")
  expect(signed).toHaveLength(1)
  await page.keyboard.press("Escape")
  await page.goto("/profile?lang=en&signer=injected")
  await page.locator(".account button").click()
  await page.getByText("Pulls", { exact: true }).click()
  await expect(page.locator("#p-pulls .rows li")).toHaveCount(1)
})

test("a purchase that is not completed returns what it paid", async ({ page }) => {
  const { chain, signed } = await serve(page)
  await connect(page)
  await button(page).click()
  await expect(button(page)).toHaveText("Drawing your coin…")
  chain.pass({ slots: 96 })
  await expect(button(page)).toHaveText("Refunding…")
  await expect(description(page)).toContainText(`Returning ${sol(price)} to you.`)
  const purchase = await transaction(page).getAttribute("href")
  await chain.refund()
  await page.waitForTimeout(3_000)
  await expect(button(page)).toHaveText("Refunding…")
  await chain.claim()
  await expect(description(page)).toContainText(`${sol(price)} was returned to your wallet.`)
  // Now it is the transaction that paid the price back.
  await expect(transaction(page)).toHaveCount(1)
  await expect(transaction(page)).not.toHaveAttribute("href", purchase!)
  await expect(button(page)).toHaveText("Draw now")
  await expect(page.locator("dialog[open], .result-card")).toHaveCount(0)
  expect(signed).toHaveLength(1)
})

test("nothing opens the wallet while the buyer cannot draw", async ({ page }) => {
  const { chain, signed, control } = await serve(page)
  await connect(page)
  control.intake = "stopped"
  await press(page)
  await expect(button(page)).toHaveText("Not open now")
  control.intake = "open"
  await expect(button(page)).toHaveText("Draw now")
  await chain.set({ busy: true })
  await press(page)
  await expect(button(page)).toHaveText("Someone is drawing")
  await chain.set({ busy: false })
  await expect(button(page)).toHaveText("Draw now")
  control.unreadable = true
  await press(page)
  await expect(button(page)).toHaveText("Check again")
  // While nothing can be read, this press only reads again. Later the page finds out on its own.
  await button(page).click()
  await expect(button(page)).toHaveText("Check again")
  control.unreadable = false
  await expect(button(page)).toHaveText("Draw now")
  expect(signed).toHaveLength(0)
  expect(control.quoted).toHaveLength(0)
})

test("a declined signature and a refusal both leave the draw to the buyer", async ({ page }) => {
  const { chain, signed, control } = await serve(page)
  await connect(page)
  control.decline = true
  await button(page).click()
  await expect(description(page)).toHaveText("Signature cancelled. Nothing was sent.")
  expect(chain.calls.sent).toBe(0)
  control.decline = false
  chain.network.send = 7005
  await button(page).click()
  await expect(description(page)).toHaveText("You can draw now. No payment was made earlier.")
  await page.waitForTimeout(1_000)
  expect(signed).toHaveLength(1)
})

test("another wallet never sees or continues this wallet's purchase", async ({ page }) => {
  const { signed } = await serve(page)
  await connect(page)
  await button(page).click()
  await expect(button(page)).toHaveText("Drawing your coin…")
  await page.locator(".account-trigger").click()
  await page.getByRole("menuitem", { name: "Sign out" }).click()
  await expect(button(page)).toHaveText("Draw now")
  await expect(description(page)).not.toContainText("Purchase confirmed")
  await page.locator(".account button").click()
  await expect(button(page)).toHaveText("Drawing your coin…")
  expect(signed).toHaveLength(1)
})

for (const from of ["/market", "/coins/10", "/profile"])
  test(`Draw now on ${from} goes on to the one approval`, async ({ page }) => {
    const { signed, control } = await serve(page)
    await page.goto(from + "?lang=en&signer=injected")
    await page.locator(".account button").click()
    await expect(page.locator(".account-trigger")).toBeVisible()
    await page.locator("#content a[data-free-draw]").first().click()
    await expect(page).toHaveURL((url) => url.pathname === "/")
    await expect(button(page)).toHaveText("Drawing your coin…")
    expect(control.quoted).toEqual([BigInt(price)])
    expect(signed).toHaveLength(1)
    // The press is used up: coming back later starts nothing.
    await page.reload()
    await expect(button(page)).toHaveText("Draw now")
    expect(signed).toHaveLength(1)
  })

test("signing in reads the pool again before anything else", async ({ page }) => {
  const { chain, signed, control } = await serve(page)
  await chain.set({ busy: true })
  await page.goto("/?lang=en&signer=injected")
  // A visitor is not told about other buyers. The press signs in, and the draw then stops at the taken pool.
  await expect(button(page)).toHaveText("Draw now")
  await button(page).click()
  await expect(page.locator(".account-trigger")).toBeVisible()
  await expect(button(page)).toHaveText("Someone is drawing")
  await expect(description(page)).toHaveText("You can draw here when it finishes.")
  expect(signed).toHaveLength(0)
  expect(control.quoted).toHaveLength(0)
})

test("one lamport decides between buying and adding SOL", async ({ page }) => {
  const { signed, control } = await serve(page)
  const cost = (381 + 505 + 2 * 128) * RENT_PER_BYTE + 10_000
  const needed = balanceForDraw(price, { cost, reserve: 128 * RENT_PER_BYTE })
  control.balance = needed - 1
  await connect(page)
  await button(page).click()
  const sheet = page.getByRole("dialog", { name: "Add SOL" })
  await expect(sheet).toContainText(`${sol(needed)} to draw`)
  expect(signed).toHaveLength(0)
  // SOL arrives while the sheet is open. It says so, and the wallet still waits for the buyer.
  control.balance = needed
  await expect(sheet).toContainText("arrived")
  await page.keyboard.press("Escape")
  await expect(sheet).toHaveCount(0)
  await expect(button(page)).toHaveText("Draw now")
  expect(signed).toHaveLength(0)
  await button(page).click()
  await expect(button(page)).toHaveText("Drawing your coin…")
  expect(signed).toHaveLength(1)
})

test("an unreadable result keeps its transaction and asks for no second signature", async ({
  page,
}) => {
  const { chain, signed, control } = await serve(page)
  await connect(page)
  const { sendRawTransaction } = chain.rpc
  chain.rpc.sendRawTransaction = async (raw) => {
    control.unreadable = true
    return sendRawTransaction(raw)
  }
  await button(page).click()
  await expect(button(page)).toHaveText("Checking purchase…")
  await expect(transaction(page)).toHaveCount(1)
  const purchase = await transaction(page).getAttribute("href")
  await expect(button(page)).toHaveText("Check again")
  await expect(transaction(page)).toHaveAttribute("href", purchase!)
  await button(page).click()
  await expect(transaction(page)).toHaveAttribute("href", purchase!)
  await expect(button(page)).toHaveText("Check again")
  control.unreadable = false
  await expect(button(page)).toHaveText("Drawing your coin…", { timeout: 60_000 })
  expect(signed).toHaveLength(1)
})

test("a result tells its value and chance in the buyer's language, whole on every screen", async ({
  page,
}) => {
  const { chain } = await serve(page)
  const buyer = chain.wallet.publicKey.toBase58()
  const damaged = savedPurchase(buyer, { serial: 2, ticket: "1".repeat(32) })
  await savePurchases(page, buyer, [
    savedPurchase(buyer, { serial: 1, poolBefore: 88 }),
    // This browser lost the count, so there is no chance to tell.
    { ...damaged, poolBefore: undefined! },
  ])
  const words = {
    en: ["demo value", "1 of 88, a 1.1% chance"],
    ja: ["参考価格(デモ)", "当選確率 1/88(1.1%)"],
    "zh-CN": ["参考价(演示)", "抽取概率 1/88(1.1%)"],
    ko: ["참고가(데모)", "당첨 확률 1/88(1.1%)"],
  }
  for (const [lang, [value, chance]] of Object.entries(words)) {
    await page.goto(`/profile?lang=${lang}&signer=injected`)
    await page.locator(".account button").click()
    await page.locator("input[value=pulls]").check({ force: true })
    for (const [name, text] of [
      ["Theron Owl", `${value} · ${chance}`],
      ["Myrsa Owl", value],
    ] as const) {
      await page.locator("#p-pulls").getByRole("button", { name, exact: true }).click()
      const line = page.locator("dialog[open] .prize-value")
      // No phone is 280 px wide. There the line has to break, as it would for a long amount.
      for (const width of [280, 360, 390, 1440]) {
        await page.setViewportSize({ width, height: 844 })
        const seen = await line.evaluate((p) => {
          const amount = p.querySelector("b")!
          const phrases = [...p.querySelectorAll(":scope > span")]
          return {
            text: p.textContent.replace(amount.textContent, "").trim(),
            lines: new Set(phrases.map((e) => Math.round(e.getBoundingClientRect().bottom))).size,
            broken: phrases.filter((phrase) => {
              const range = document.createRange()
              range.selectNodeContents(phrase)
              // The amount is taller than the words after it, so a line is where two boxes overlap.
              const boxes = [...range.getClientRects()].filter((box) => box.width)
              return boxes.some((box) => box.top >= boxes[0]!.bottom)
            }).length,
            outside: phrases.some((phrase) => {
              const { left, right } = phrase.getBoundingClientRect()
              return left < 0 || right > document.documentElement.clientWidth
            }),
          }
        })
        expect.soft(seen, `${name}, ${lang} at ${width}px`).toEqual({
          text,
          lines: width === 280 && text !== value ? 2 : expect.any(Number),
          broken: 0,
          outside: false,
        })
      }
      await page.keyboard.press("Escape")
      await expect(page.locator("dialog[open]")).toHaveCount(0)
    }
  }
})
