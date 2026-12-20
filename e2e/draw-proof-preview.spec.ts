import { join } from "node:path"

import { expect, test, type Page } from "@playwright/test"

const cases = [
  { mode: "proof", en: "Recorded on Solana", ja: "Solana に記録済み", status: "Recorded" },
  {
    mode: "proof-recording",
    en: "Recording on Solana",
    ja: "Solana に記録中",
    status: "Recording",
  },
  {
    mode: "proof-mismatch",
    en: "Recalculation mismatch",
    ja: "再計算と照合結果が不一致",
    status: "Mismatch",
  },
  {
    mode: "proof-unavailable",
    en: "Proof unavailable",
    ja: "証明を取得できません",
    status: "Proof unavailable",
  },
  { mode: "held", en: "Refund available from", ja: "返金可能日時", status: "Pending" },
  { mode: "refundable", en: "Refund 12 USDC", ja: "12 USDC を返金", status: "Refund available" },
  { mode: "refunded", en: "12 USDC refunded", ja: "12 USDC を返金済み", status: "Refunded" },
  {
    mode: "orao",
    en: "Selection replayed from ORAO",
    ja: "ORAOの乱数で再計算した結果",
    status: "Recorded",
  },
  {
    mode: "held-orao-fixed",
    en: "Waiting for the result to be published",
    ja: "結果の公開を待っています",
    status: "Pending",
  },
] as const

const copy = {
  en: {
    preview: "Draw review · Sample data",
    checks: "Draw checks",
    proofFields: [
      "VRF input",
      "Public key",
      "Proof",
      "Output",
      "Pool at admission",
      "Commit",
      "Request",
      "Transfer",
    ],
    recording: ["Recalculation matches", "Recording on Solana", "Awaiting receipt"],
    purchaseTx: "Purchase transaction",
    settlementTx: "Settlement transaction",
    done: "Done",
    details: "Proof",
    close: "Close",
    profile: "Your coins",
    pulls: "Pulls",
    open: "View draw details",
    retry: "Retry",
    refund: "Refund 12 USDC",
    refunded: "12 USDC refunded",
    waiting: "Waiting for the result to be published",
    refundDate: "Refund available from",
    mismatch: "Show mismatch",
    tx: "Sample transaction",
    refundTx: "Refund transaction",
    statuses: {},
  },
  ja: {
    preview: "抽選レビュー・模擬データ",
    checks: "抽選の確認項目",
    proofFields: [
      "VRF 入力",
      "公開鍵",
      "抽選の証明",
      "出力",
      "受付時のプール",
      "コミット",
      "リクエスト",
      "移転",
    ],
    recording: ["再計算の結果が一致", "Solana に記録中", "受け取り待ち"],
    purchaseTx: "購入取引",
    settlementTx: "決済取引",
    done: "完了",
    details: "抽選の証明",
    close: "閉じる",
    profile: "保有コイン",
    pulls: "抽選履歴",
    open: "抽選の詳細を表示",
    retry: "再試行",
    refund: "12 USDC を返金",
    refunded: "12 USDC を返金済み",
    waiting: "結果の公開を待っています",
    refundDate: "返金可能日時",
    mismatch: "不一致の項目を表示",
    tx: "模擬トランザクション",
    refundTx: "返金取引",
    statuses: {
      Recorded: "記録済み",
      Recording: "記録中",
      Mismatch: "不一致",
      "Proof unavailable": "証明を取得できません",
      Pending: "保留中",
      "Refund available": "返金可能",
      Refunded: "返金済み",
    },
  },
} satisfies Record<
  "en" | "ja",
  { statuses: Partial<Record<(typeof cases)[number]["status"], string>> } & Record<string, unknown>
>

function monitor(page: Page, origin: string) {
  const errors: string[] = []
  const writes: string[] = []
  const external: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") errors.push(message.text())
  })
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (request.method() !== "GET" && request.method() !== "HEAD") writes.push(request.url())
    if (["fetch", "xhr", "websocket"].includes(request.resourceType()) && url.origin !== origin)
      external.push(request.url())
  })
  return { errors, writes, external }
}

for (const width of [1440, 390]) {
  for (const locale of ["en", "ja"] as const) {
    test.describe(`${width}px ${locale}`, () => {
      test.use({ viewport: { width, height: width === 390 ? 844 : 1000 }, timezoneId: "UTC" })
      test.skip(!process.env.LUS97_PREVIEW, "Run against the isolated pr-preview build")
      for (const scenario of cases) {
        test(scenario.mode, async ({ page, baseURL }, testInfo) => {
          const words = copy[locale]
          const traffic = monitor(page, new URL(baseURL!).origin)
          const query = new URLSearchParams({ review: scenario.mode, lang: locale })
          const response = await page.goto(`/?${query}`)
          expect(response?.status()).toBe(200)
          await expect(page).toHaveURL((url) => url.pathname === "/" && url.search === `?${query}`)
          await expect(page.locator("html")).toHaveAttribute("lang", locale)
          const dialog = page.getByRole("dialog").filter({ hasText: words.preview })
          await expect(dialog).toBeVisible()
          await expect
            .poll(() =>
              dialog
                .locator(".result-img img")
                .evaluate((image: HTMLImageElement) => image.naturalWidth),
            )
            .toBeGreaterThan(0)
          const disclosure = dialog.locator("details.proof")
          const checks = dialog.getByRole("list", { name: words.checks })
          const proof = scenario.mode.startsWith("proof")
          const legacy = scenario.mode === "orao"
          if (proof || legacy) {
            await expect(disclosure).toHaveJSProperty("open", false)
            if (proof) {
              await expect(checks.getByRole("listitem")).toHaveCount(3)
              await expect(checks).toContainText(scenario[locale])
              if (scenario.mode === "proof-recording") {
                for (const line of words.recording) await expect(checks).toContainText(line)
              }
              await expect(dialog.locator(".checks .bad")).toHaveCount(
                Number(scenario.mode === "proof-mismatch"),
              )
              await expect(dialog).not.toContainText(/Waiting for the index|インデックスの反映待ち/)
            } else {
              await disclosure.locator("summary").click()
              await expect(disclosure).toContainText(scenario[locale])
            }
          } else {
            await expect(dialog).toContainText(scenario[locale])
            await expect(disclosure).toHaveCount(0)
          }
          if (scenario.mode === "held" || scenario.mode === "held-orao-fixed") {
            await expect(dialog.getByRole("button", { name: words.waiting })).toBeDisabled()
            await expect(dialog.getByRole("button", { name: words.refund })).toHaveCount(0)
            if (scenario.mode === "held-orao-fixed")
              await expect(dialog).not.toContainText(words.refundDate)
          }
          if (scenario.mode === "proof-mismatch") {
            await dialog.getByRole("button", { name: words.mismatch }).click()
            await expect(disclosure).toHaveJSProperty("open", true)
            await expect(disclosure.locator("[aria-invalid=true]")).toBeFocused()
          }
          if (scenario.mode === "proof") {
            await expect(disclosure.locator("summary")).toHaveText(words.details)
            await disclosure.locator("summary").click()
            const rows = disclosure.locator("dt")
            await expect(rows).toHaveText(words.proofFields)
            await expect(disclosure.locator("code[title]").first()).toBeVisible()
            const transfer = disclosure.locator("dd a").last()
            await transfer.click()
            const reference = page.getByRole("dialog", { name: words.tx })
            await expect(reference).toContainText("sample-settlement")
            await reference.getByRole("button", { name: words.close }).click()
            await expect(reference).toHaveCount(0)
          }
          if (process.env.LUS97_SHOTS_DIR && locale === "ja") {
            await page.screenshot({
              path: join(process.env.LUS97_SHOTS_DIR, `${scenario.mode}-${width}.png`),
              animations: "disabled",
            })
          }
          await dialog.getByRole("button", { name: words.done }).click()
          await expect(dialog).toHaveCount(0)
          await expect(page).toHaveURL((url) => url.pathname === "/" && url.search === `?${query}`)
          await page.getByRole("button", { name: words.open }).click()
          await expect(dialog).toBeVisible()
          await dialog.getByRole("link", { name: words.profile }).click()
          await expect(page).toHaveURL(
            (url) =>
              url.pathname === "/profile" &&
              url.searchParams.get("review") === scenario.mode &&
              url.searchParams.get("lang") === locale,
          )
          await page.getByText(words.pulls, { exact: true }).click()
          const row = page.locator("#p-pulls")
          const statuses: Partial<Record<(typeof cases)[number]["status"], string>> = words.statuses
          await expect(row).toContainText(statuses[scenario.status] ?? scenario.status)
          if (scenario.mode === "proof-recording" || scenario.mode === "refunded")
            await expect(row.locator("img")).toHaveAttribute("src", "/gacha/pack.webp")
          if (scenario.mode === "proof-recording" || scenario.mode === "refunded") {
            const tx = scenario.mode === "refunded" ? words.refundTx : words.purchaseTx
            await expect(row.getByRole("link", { name: tx })).toBeVisible()
          }
          await row.getByRole("button", { name: words.open }).click()
          await expect(dialog).toBeVisible()
          if (legacy) await disclosure.locator("summary").click()
          await expect(dialog).toContainText(scenario[locale])
          if (
            process.env.LUS97_SHOTS_DIR &&
            locale === "ja" &&
            ["proof-recording", "refunded"].includes(scenario.mode)
          ) {
            await dialog.getByRole("button", { name: words.close }).click()
            await expect(dialog).toHaveCount(0)
            await page.evaluate(() => scrollTo(0, 0))
            await page.screenshot({
              path: join(process.env.LUS97_SHOTS_DIR, `pulls-${scenario.mode}-${width}.png`),
              animations: "disabled",
            })
          }
          await testInfo.attach("browser-traffic", {
            body: JSON.stringify(traffic),
            contentType: "application/json",
          })
          expect(traffic).toEqual({ errors: [], writes: [], external: [] })
        })
      }
      for (const refund of [true, false]) {
        const from = refund ? "refundable" : "proof-unavailable"
        const to = refund ? "refunded" : "proof"
        test(`${from} keeps ${to} in Pulls after the action`, async ({ page, baseURL }) => {
          const words = copy[locale]
          const traffic = monitor(page, new URL(baseURL!).origin)
          const query = new URLSearchParams({ review: from, lang: locale })
          const target = `/profile?${new URLSearchParams({ review: to, lang: locale })}`
          await page.goto(`/?${query}`)
          const dialog = page.getByRole("dialog").filter({ hasText: words.preview })
          const action = refund ? words.refund : words.retry
          const details = refund ? words.refunded : cases[0][locale]
          const profileLink = dialog.getByRole("link", { name: words.profile })

          await dialog.getByRole("button", { name: action }).click()
          await expect(dialog).toContainText(details)
          await expect(dialog.getByRole("button", { name: action })).toHaveCount(0)
          await expect(profileLink).toHaveAttribute("href", target)

          await dialog.getByRole("button", { name: words.done }).click()
          await expect(dialog).toHaveCount(0)
          await page.getByRole("button", { name: words.open }).click()
          await expect(dialog).toContainText(details)
          await expect(profileLink).toHaveAttribute("href", target)
          await profileLink.click()
          await expect(page).toHaveURL(target)
          await page.getByText(words.pulls, { exact: true }).click()

          const row = page.locator("#p-pulls")
          const status = refund ? "Refunded" : "Recorded"
          const statuses: Partial<Record<typeof status, string>> = words.statuses
          await expect(row).toContainText(statuses[status] ?? status)
          await row
            .getByRole("link", { name: refund ? words.refundTx : words.settlementTx })
            .click()
          const transaction = page.getByRole("dialog", { name: words.tx })
          await expect(transaction).toContainText(refund ? "sample-refund" : "sample-settlement")
          await transaction.getByRole("button", { name: words.close }).click()
          await row.getByRole("button", { name: words.open }).click()
          await expect(dialog).toContainText(details)
          if (refund) await expect(dialog.getByRole("link", { name: words.refundTx })).toBeVisible()
          await expect(dialog.getByRole("button", { name: action })).toHaveCount(0)
          expect(traffic).toEqual({ errors: [], writes: [], external: [] })
        })
      }
    })
  }
}

test.describe("review navigation", () => {
  test.skip(!process.env.LUS97_PREVIEW, "Run against the isolated pr-preview build")

  test("Back closes the sample transaction sheet", async ({ page }) => {
    await page.goto("/?review=proof&lang=en")
    await page.getByRole("link", { name: "Your coins" }).click()
    await page.getByText("Pulls", { exact: true }).click()
    await page.getByRole("link", { name: "Settlement transaction" }).click()
    const transaction = page.getByRole("dialog", { name: "Sample transaction" })
    await expect(transaction).toBeVisible()
    await page.goBack()
    await expect(page).toHaveURL("/?review=proof&lang=en")
    await expect(transaction).toHaveCount(0)
  })

  test("closing the updated result returns keyboard focus to the Pulls row", async ({ page }) => {
    await page.goto("/profile?review=refundable&lang=en")
    await page.getByText("Pulls", { exact: true }).click()
    const row = page.getByRole("button", { name: "View draw details" })
    await row.focus()
    await page.keyboard.press("Enter")
    const dialog = page.getByRole("dialog").filter({ hasText: copy.en.preview })
    await dialog.getByRole("button", { name: copy.en.refund }).click()
    await dialog.getByRole("button", { name: copy.en.done }).click()
    await expect(page.locator("#p-pulls")).toContainText("Refunded")
    await expect(row).toBeFocused()
  })
})

test.describe("normal build", () => {
  test.skip(!process.env.LUS97_NORMAL_BUILD, "Run against the normal build")
  test("review parameters leave Gacha and Profile in their usual guest states", async ({
    page,
  }) => {
    for (const { mode } of cases) {
      await page.goto(`/?review=${mode}&lang=en`)
      await expect(page.locator("#m-action")).toContainText("Draw now")
      await expect(page.getByText(copy.en.preview)).toHaveCount(0)
      await page.goto(`/profile?review=${mode}&lang=ja`)
      await page.getByText(copy.ja.pulls, { exact: true }).click()
      await expect(page.locator("#p-pulls")).toContainText("ログイン")
      await expect(page.getByText(copy.ja.preview)).toHaveCount(0)
    }
  })
})
