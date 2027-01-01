import { expect } from "@playwright/test"

import { expectCoinOwnership } from "./coin-ownership"
import { markDocument } from "./same-document"
import { test } from "./test"

const signature =
  "3NdRmTsz4cr8WueG7mhc1p7fy32YWsHENMgVwrbe8QE8aqrHVUkXgufW78nUvL8km9ST5SechCLY9VUqsXReeAAW"
const pool = "EUr22n9XtnfKPqJoZCQNj4W1fLQ3TEY5QHpWQ3t9svsr"
const indexedMint = {
  pool,
  asset: {
    serial: 52,
    id: "h5XhTFoJ62YLAJXJfB8JguAnwB1Lx7cD1chkwFPCAu7",
    minted: true,
    inEscrow: true,
  },
  index: { indexedAt: 1797011437046, backlog: 0, historyError: null },
  history: [
    { signature, kind: "create", from: null, to: pool, slot: 531159608, blockTime: 1796813599 },
  ],
}

test("shows the indexed mint, destination and transaction for the selected coin", async ({
  page,
}) => {
  await page.route("**/api/v3/assets/52", (route) => route.fulfill({ json: indexedMint }))
  await page.goto("/coins/52?lang=en")
  await page.getByRole("tab", { name: "Activity" }).click()
  const panel = page.getByRole("tabpanel")
  const row = panel.getByRole("row").filter({ hasText: "Mint" })
  await expect(row.getByText("Mint", { exact: true })).toBeVisible({ timeout: 5_000 })
  await expect(row.getByRole("link", { name: /Pool/ })).toHaveAttribute(
    "href",
    `https://explorer.solana.com/address/${pool}?cluster=devnet`,
  )
  await expect(row.getByRole("link", { name: /Transaction/ })).toHaveAttribute(
    "href",
    `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
  )
  await expect(row.locator("time")).toHaveAttribute("datetime", "2026-12-09T10:53:19.000Z")
  await expect(row.locator("time")).toHaveAttribute("title", /2026/)
  await expect(row.locator("time")).toHaveAttribute("aria-label", /2026/)
})

test("back within the same document dismisses an open coin Activity filter", async ({ page }) => {
  await page.route("**/api/v3/assets/52", (route) => route.fulfill({ json: indexedMint }))
  await page.goto("/market?lang=en")
  // Until the page has started, a press on a card loads the coin as a new document.
  await expect(page.locator("#main-navigation")).toHaveAttribute("data-routed")
  const sameDocument = await markDocument(page)
  await page.locator('.market-catalog a.prize[href^="/coins/52"]').first().click()
  await page.getByRole("tab", { name: "Activity" }).click()
  await page.getByRole("button", { name: "Sort & filter" }).click()
  await expect(page.getByRole("dialog", { name: "Sort & filter" })).toBeVisible()

  await page.goBack()
  await expect(page).toHaveURL(/\/market\?lang=en$/)
  await expect(page.locator("dialog.sort-filter[open]")).toHaveCount(0)
  expect(await sameDocument()).toBe(true)
})

test("the coin sheet keeps Activity filters operable and clears the overlay when closed", async ({
  page,
}) => {
  await page.route("**/api/v3/assets/52", (route) => route.fulfill({ json: indexedMint }))
  await page.goto("/?coin=52&lang=en")
  const coin = page.getByRole("dialog", { name: "Nerissa Dolphin Nymph" })
  await coin.getByRole("tab", { name: "Activity" }).click()
  await coin.getByRole("button", { name: "Sort & filter" }).click()
  const filters = page.getByRole("dialog", { name: "Sort & filter" })
  await filters.getByRole("checkbox", { name: "Transfer" }).check({ timeout: 5_000 })
  await filters.getByRole("button", { name: "Show 0 results" }).click()
  await expect(filters).toBeHidden()
  await expect(coin.getByText("No matching activity")).toBeVisible()
  await coin.getByRole("button", { name: "Close", exact: true }).click()
  await expect(coin).toBeHidden()
  await expect(filters).toHaveCount(0)
})

test("long coin Activity scrolls under its fixed heading without a footer action", async ({
  page,
}) => {
  await page.route("**/api/v3/assets/52", (route) =>
    route.fulfill({
      json: {
        ...indexedMint,
        history: Array.from({ length: 12 }, (_, index) => ({
          ...indexedMint.history[0],
          signature: signature.slice(0, -2) + (index + 11),
          slot: 531159608 + index,
        })),
      },
    }),
  )
  await page.goto("/?coin=52&lang=en")
  const dialog = page.getByRole("dialog", { name: "Nerissa Dolphin Nymph" })
  await expectCoinOwnership(dialog, "In the pool")
  const rows = dialog.getByRole("rowgroup").getByRole("row")
  await dialog.getByRole("tab", { name: "Activity" }).click()
  await expect(rows).toHaveCount(10)
  const heading = dialog.getByRole("heading", { level: 2, name: "Nerissa Dolphin Nymph" })
  await expect(heading).toBeInViewport()
  await expect(dialog.locator(".sheet-actions")).toHaveCount(0)
  // The viewport check confirms the open sheet has rendered and started any entrance motion.
  await dialog.evaluate(async (sheet) => {
    await Promise.all(sheet.getAnimations().map((animation) => animation.finished))
  })
  const before = await heading.boundingBox()
  const body = dialog.locator(".sheet-body")
  const showMore = dialog.getByRole("button", { name: "Show more" })
  await showMore.scrollIntoViewIfNeeded()
  await expect.poll(() => body.evaluate((node) => node.scrollTop)).toBeGreaterThan(0)
  await expect(heading).toBeInViewport()
  expect(await heading.boundingBox()).toEqual(before)
  await showMore.click()
  await expect(rows).toHaveCount(12)
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()
})

for (const width of [1440, 390]) {
  test(`Escape closes the Activity filter before the coin sheet at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width === 1440 ? 1000 : 844 })
    await page.route("**/api/v3/assets/52", (route) => route.fulfill({ json: indexedMint }))
    await page.goto("/?coin=52&lang=en")
    const coin = page.getByRole("dialog", { name: "Nerissa Dolphin Nymph" })
    await coin.getByRole("tab", { name: "Activity" }).click()
    const trigger = coin.getByRole("button", { name: "Sort & filter" })
    await trigger.click()
    const filters = page.getByRole("dialog", { name: "Sort & filter" })
    const transfer = filters.getByRole("checkbox", { name: "Transfer" })
    await transfer.focus()
    await expect(transfer).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(filters).toBeHidden()
    await expect(coin).toBeVisible({ timeout: 5_000 })
    await expect(trigger).toBeFocused()
    await trigger.click({ trial: true, timeout: 3_000 })
    await page.keyboard.press("Escape")
    await expect(coin).toBeHidden()
  })
}

test("shows the available activity rows when the index has a partial history", async ({ page }) => {
  await page.route("**/api/v3/assets/52", (route) =>
    route.fulfill({
      json: {
        ...indexedMint,
        index: { ...indexedMint.index, backlog: 7, historyError: "RPC rate limit (429)" },
      },
    }),
  )
  await page.goto("/coins/52?lang=en")
  await page.getByRole("tab", { name: "Activity" }).click()
  const panel = page.getByRole("tabpanel")
  await expect(panel.getByRole("row").filter({ hasText: "Mint" })).toBeVisible()
  await expect(panel.getByText("Some activity may be missing")).toHaveCount(0, { timeout: 3_000 })
  await expect(panel.getByRole("button", { name: "Retry" })).toHaveCount(0)
})

test("distinguishes an index error from an empty history and retries in Activity", async ({
  page,
}) => {
  let count = 0
  await page.route("**/api/v3/assets/52", (route) => {
    count++
    if (count === 1) return route.fulfill({ status: 503, json: { error: "Index unavailable" } })
    return route.fulfill({
      json: {
        pool,
        asset: { serial: 52, id: "h5XhTFoJ62YLAJXJfB8JguAnwB1Lx7cD1chkwFPCAu7", minted: true },
        index: { indexedAt: 1797011437046, backlog: 0, historyError: null },
        history: [],
      },
    })
  })
  await page.goto("/coins/52?lang=ja")
  await page.getByRole("tab", { name: "履歴" }).click()
  await expect(page.getByRole("alert")).toContainText("履歴を取得できません")
  await page.getByRole("button", { name: "再試行" }).click()
  await expect(page.getByRole("tabpanel")).toContainText("まだ履歴はありません")
  await expect(page.getByRole("tab", { name: "履歴" })).toHaveAttribute("aria-selected", "true")
})

test.describe("isolated Activity design review", () => {
  test.skip(process.env.ACTIVITY_REVIEW !== "1", "Requires the design-review Worker build")

  test("shows recorded kinds and exact prices in four languages without horizontal scrolling", async ({
    page,
  }) => {
    const languages = [
      ["en", ["Burn", "Sale", "Listing", "Transfer", "Mint"]],
      ["ja", ["焼却", "売却", "出品", "移転", "発行"]],
      ["zh-CN", ["销毁", "成交", "挂单", "转移", "铸造"]],
      ["ko", ["소각", "판매", "판매 등록", "이전", "발행"]],
    ] as const
    await page.goto("/design-review")
    await expect(page.getByRole("heading", { name: "Coin Activity" })).toBeVisible()
    for (const [lang, kinds] of languages) {
      await page.goto(`/coins/53?activity=1&lang=${lang}`)
      const rows = page.getByRole("rowgroup").getByRole("row")
      await expect(rows.getByRole("cell").locator("b")).toHaveText([...kinds])
      await expect(rows.nth(1)).toContainText("9.875 SOL")
      await expect(rows.nth(2)).toContainText("10.125 SOL")
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
    }
  })

  test("paginates history and keeps missing price, parties and time empty", async ({ page }) => {
    await page.goto("/coins/56?activity=1&lang=en")
    const rows = page.getByRole("rowgroup").getByRole("row")
    await expect(rows).toHaveCount(10)
    const more = page.getByRole("button", { name: "Show more" })
    await more.click()
    await expect(rows).toHaveCount(12)
    await expect(more).toHaveCount(0)
    await expect(rows.last()).toContainText("Mint")

    await page.goto("/coins/54?activity=1&lang=en")
    const sale = rows.filter({ hasText: "Sale" })
    await expect(sale).toBeVisible()
    await expect(sale.getByRole("link")).toHaveCount(0)
    await expect(sale.locator("time")).toHaveCount(0)
    await expect(sale).not.toContainText("SOL")

    await page.goto("/coins/55?activity=1&lang=en")
    const you = rows.getByRole("link", { name: /^You/ })
    await expect(you).toHaveAttribute("title", "US517G5965aydkZ46HS38QLi7UQiSojurfbQfKCELFx")
  })

  test("emphasizes mobile prices, identifies one-way parties and centers empty history", async ({
    page,
  }) => {
    for (const width of [360, 390, 1440]) {
      await page.setViewportSize({ width, height: 844 })
      for (const lang of ["en", "ja"]) {
        const ja = lang === "ja"
        await page.goto(`/coins/53?activity=1&lang=${lang}`)
        const rows = page.getByRole("rowgroup").getByRole("row")
        const price = rows.getByText("9.875 SOL")
        await expect(price).toBeVisible()
        const weight = await price.evaluate((node) => Number(getComputedStyle(node).fontWeight))
        if (width < 640) {
          expect(weight).toBeGreaterThanOrEqual(500)
          const from = ja ? "送り元" : "From"
          await expect(rows.filter({ hasText: ja ? "焼却" : "Burn" }).getByText(from)).toBeVisible()
          await expect(
            rows.filter({ hasText: ja ? "出品" : "Listing" }).getByText(from),
          ).toBeVisible()
          const mint = rows.filter({ hasText: ja ? "発行" : "Mint" })
          await expect(mint.getByText(ja ? "宛先" : "To", { exact: true })).toBeVisible()
        } else {
          expect(weight).toBe(400)
        }

        await page.goto(`/coins/57?activity=1&lang=${lang}`)
        const empty = page.getByText(ja ? "まだ履歴はありません" : "No activity yet")
        await expect(empty).toBeVisible()
        const deviation = await empty.evaluate((node) => {
          const range = document.createRange()
          range.selectNodeContents(node)
          const text = range.getBoundingClientRect()
          const card = node.closest('[role="status"]')?.getBoundingClientRect()
          return card && Math.abs(text.left + text.width / 2 - (card.left + card.width / 2))
        })
        expect(deviation).toBeLessThan(2)
      }
    }
  })

  test("applies multiple activity kinds and oldest order only on confirmation", async ({
    page,
  }) => {
    await page.goto("/coins/53?activity=1&lang=en")
    const panel = page.getByRole("tabpanel")
    const rows = panel.getByRole("rowgroup").getByRole("row")
    const trigger = panel.getByRole("button", { name: "Sort & filter" })
    const filters = page.getByRole("dialog", { name: "Sort & filter" })
    await expect(rows).toHaveCount(5)
    await trigger.click()
    await filters.getByRole("radio", { name: "Oldest first" }).check()
    await filters.getByRole("checkbox", { name: "Mint" }).check()
    await filters.getByRole("checkbox", { name: "Sale" }).check()
    await expect(filters.getByRole("button", { name: "Show 2 results" })).toBeVisible()
    await expect(rows).toHaveCount(5)
    await filters.getByRole("button", { name: "Close" }).click()
    await expect(filters).toBeHidden()

    await trigger.click()
    await expect(filters.getByRole("radio", { name: "Newest first" })).toBeChecked()
    await expect(filters.getByRole("checkbox", { name: "Mint" })).not.toBeChecked()
    await filters.getByRole("radio", { name: "Oldest first" }).check()
    await filters.getByRole("checkbox", { name: "Mint" }).check()
    await filters.getByRole("checkbox", { name: "Sale" }).check()
    await filters.getByRole("button", { name: "Show 2 results" }).click()
    await expect(filters).toBeHidden()
    await expect(rows.locator("b")).toHaveText(["Mint", "Sale"])

    await page.getByRole("tab", { name: "Proof" }).click()
    await page.getByRole("tab", { name: "Activity" }).click()
    await expect(rows.locator("b")).toHaveText(["Mint", "Sale"])
    await trigger.click()
    await filters.getByRole("button", { name: "Reset" }).click()
    await expect(rows.locator("b")).toHaveText(["Mint", "Sale"])
    await filters.getByRole("button", { name: "Show 5 results" }).click()
    await expect(filters).toBeHidden()
    await expect(rows.locator("b")).toHaveText(["Burn", "Sale", "Listing", "Transfer", "Mint"])
  })
})
