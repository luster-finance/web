import { expect, type Locator, type Page, type Route } from "@playwright/test"

import { fixtureWallet, pool } from "../scripts/design-review/data"
import { message } from "../src/i18n/messages"
import { expectCoinOwnership } from "./coin-ownership"
import { firstWallet, useTestWallet } from "./read-only-wallet"
import { test } from "./test"

const copy = [
  ["en", "Couldn't load this data. Check your connection and try again.", "Coin not found"],
  [
    "ja",
    "データを読み込めません。通信を確認して、もう一度お試しください。",
    "コインが見つかりません",
  ],
  ["zh-CN", "无法加载数据。请检查网络连接后重试。", "找不到该硬币"],
  [
    "ko",
    "데이터를 불러올 수 없습니다. 연결을 확인한 후 다시 시도해 주세요.",
    "코인을 찾을 수 없습니다",
  ],
] as const

const preview = !!process.env.PR_PREVIEW_URL
const owner = preview ? fixtureWallet : firstWallet
const index = { indexedAt: 1797011437046, running: false }
const inventory = { index, pages: 1, total: 0, items: [] }
const coinDetail = {
  pool,
  index,
  asset: { serial: 12, id: pool, minted: true, inEscrow: true },
  history: [],
}
const sensitive = [
  "fixture-secret-value",
  "https://rpc.example.invalid/path",
  owner,
  "unrelated response field",
]
const failures = [
  {
    name: "empty HTTP 503",
    response: { status: 503, body: "" },
    diagnostic: "The index answered HTTP 503.",
  },
  {
    name: "null HTTP 200",
    response: { status: 200, json: null },
    diagnostic: "The index returned an invalid response.",
  },
  {
    name: "Worker HTTP 500",
    response: {
      status: 500,
      json: { error: "The index could not answer. Try again in a moment.", code: "internal" },
    },
    diagnostic: "The index could not answer. Try again in a moment.",
  },
  {
    name: "unconfigured HTTP 503",
    response: {
      status: 503,
      json: { error: "The index database is not configured.", code: "config" },
    },
    diagnostic: "The index database is not configured.",
  },
  {
    name: "incomplete HTTP 200",
    response: { status: 200, json: { index } },
    diagnostic: "The index returned an invalid response.",
  },
  {
    name: "unknown HTTP 500 with private data",
    response: {
      status: 500,
      json: { error: sensitive.slice(0, 3).join(" "), extra: sensitive[3] },
    },
    diagnostic: "The index answered HTTP 500.",
  },
  {
    name: "HTTP 404",
    response: { status: 404, json: { error: "No such serial", code: "not_found" } },
    diagnostic: "No such serial",
  },
] satisfies { name: string; response: Parameters<Route["fulfill"]>[0]; diagnostic: string }[]

async function respondOnce(
  page: Page,
  path: string | RegExp,
  failure: (typeof failures)[number],
  json: object,
) {
  let requests = 0
  await page.route(path, (route) => route.fulfill(++requests === 1 ? failure.response : { json }))
  return () => requests
}

const saveView = async (panel: Locator, name: string) => {
  if (!process.env.LUS207_CAPTURE) return
  await panel.page().evaluate(() => document.fonts.ready)
  await panel.screenshot({ path: test.info().outputPath(name + ".png") })
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.route("**/api/v3/inventory?*", (route) => route.fulfill({ json: inventory }))
  await page.route("**/api/v3/events?*", (route) =>
    route.fulfill({ json: { items: [], pages: 1 } }),
  )
})

for (const [locale, failureCopy, notFoundCopy] of copy) {
  // The copy depends only on the locale and whether a coin is missing. A 404 shows both sentences, one per
  // reading, so only Korean, which also has its own line breaks, goes through every failure.
  for (const failure of failures.filter(({ name }) => locale === "ko" || name === "HTTP 404")) {
    for (const reading of ["coin detail", "owned inventory"] as const) {
      test(`${reading} shows localized ${failure.name} and retries (${locale})`, async ({
        page,
      }) => {
        const logs: string[] = []
        const pageErrors: string[] = []
        page.on("console", (entry) => {
          if (entry.type() === "warning" && entry.text().startsWith("Index read failed"))
            logs.push(entry.text())
        })
        page.on("pageerror", (error) => pageErrors.push(error.message))

        const coin = reading === "coin detail"
        const requests = await respondOnce(
          page,
          coin ? "**/api/v3/assets/12" : /\/api\/v3\/inventory\?.*\bowner=/,
          failure,
          coin ? coinDetail : { ...inventory, items: [{ serial: 79 }], total: 1 },
        )
        const panel = coin ? page.getByRole("tabpanel") : page.locator("#p-coins")
        if (coin) {
          await page.goto(`/coins/12?lang=${locale}`)
          await page.getByRole("tab", { name: message("Proof", locale) }).click()
        } else {
          if (!preview) {
            await useTestWallet(page)
            await page.route("https://api.devnet.solana.com/**", (route) =>
              route.fulfill({ json: { result: { value: 42_000_000 } } }),
            )
          }
          const mode = preview ? "purchase=approval" : "signer=injected"
          await page.goto(`/profile?lang=${locale}&${mode}`)
          if (!preview) await page.locator(".account .sign-in").click()
        }

        const alert = panel.getByRole("alert")
        const paragraph = alert.locator("p")
        await expect(paragraph).toBeVisible({ timeout: 5_000 })
        await saveView(panel, "failure")
        const notFound = coin && failure.response.status === 404
        await expect(paragraph).toHaveText(notFound ? notFoundCopy : failureCopy, {
          timeout: 1_500,
        })
        expect(logs).toHaveLength(1)
        expect(logs[0]).toContain(reading)
        expect(logs[0]).toContain(String(failure.response.status))
        expect(logs[0]).toContain(failure.diagnostic)
        for (const value of sensitive) expect(logs[0]).not.toContain(value)
        if (locale === "ko")
          await expect(paragraph).toHaveCSS("word-break", notFound ? "normal" : "keep-all")

        await alert.getByRole("button", { name: message("Try again", locale) }).click()
        if (coin)
          await expectCoinOwnership(page.locator("#coin-page"), message("In the pool", locale))
        else await expect(panel.locator(".prize-name")).toHaveText("Rialva Mandorla Ducat")
        await expect(alert).toHaveCount(0)
        expect(requests()).toBe(2)
        expect(pageErrors).toEqual([])
        await saveView(panel, "recovered")
      })
    }
  }
}
