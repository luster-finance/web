import { join } from "node:path"

import { expect, test, type Locator, type Page } from "@playwright/test"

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
    en: "Recomputed selection does not match",
    ja: "再計算した抽選が一致しません",
    status: "Mismatch",
  },
  {
    mode: "proof-unavailable",
    en: "Proof unavailable",
    ja: "証明を取得できません",
    status: "Proof unavailable",
  },
  {
    mode: "held",
    en: "Refund available from",
    ja: "を過ぎても公開されなければ返金できます",
    status: "Pending",
  },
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
      "VRF public key",
      "VRF proof",
      "VRF output",
      "Stock at purchase",
      "Commit",
      "Acceptance",
      "Delivery",
    ],
    recomputed: "Selection recomputed from VRF: #42",
    owner: "Owner is your wallet samp…uyer",
    recording: ["Recording on Solana", "Awaiting receipt"],
    stock: "32 coins at purchase",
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
      "VRF 公開鍵",
      "VRF 証明",
      "VRF 出力",
      "受付時の在庫",
      "コミット",
      "受付",
      "受け渡し",
    ],
    recomputed: "VRF から抽選を再計算: #42",
    owner: "受領時のウォレット samp…uyer",
    recording: ["Solana に記録中", "受け取り待ち"],
    stock: "受付時 32 枚",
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
    refundDate: "を過ぎても公開されなければ返金できます",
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

async function renderedLines(text: Locator) {
  return text.evaluate(async (element) => {
    await document.fonts.ready
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    const lines = new Map<number, { text: string; left: number; right: number; bottom: number }>()
    for (let node = walker.nextNode(); node instanceof Text; node = walker.nextNode()) {
      let offset = 0
      for (const character of node.data) {
        range.setStart(node, offset)
        offset += character.length
        range.setEnd(node, offset)
        const { top, bottom, left, right, width } = range.getBoundingClientRect()
        if (!width) continue
        const line = lines.get(top)
        lines.set(top, {
          text: (line?.text ?? "") + character,
          left: Math.min(left, line?.left ?? left),
          right: Math.max(right, line?.right ?? right),
          bottom: Math.max(bottom, line?.bottom ?? bottom),
        })
      }
    }
    return [...lines.values()]
  })
}

function monitor(page: Page, origin: string) {
  const errors: string[] = []
  const fontPreloadWarnings: string[] = []
  const writes: string[] = []
  const external: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  page.on("console", (message) => {
    const value = message.text()
    if (
      message.type() === "warning" &&
      /\/fonts\/(Newsreader|Geist)-latin\.woff2 was preloaded using link preload but not used/.test(
        value,
      )
    ) {
      fontPreloadWarnings.push(value)
    } else if (message.type() === "error" || message.type() === "warning") {
      errors.push(value)
    }
  })
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (request.method() !== "GET" && request.method() !== "HEAD") writes.push(request.url())
    if (["http:", "https:"].includes(url.protocol) && url.origin !== origin)
      external.push(request.url())
  })
  page.on("websocket", (socket) => {
    const url = new URL(socket.url())
    url.protocol = url.protocol === "wss:" ? "https:" : "http:"
    if (url.origin !== origin) external.push(socket.url())
  })
  return { errors, writes, external, fontPreloadWarnings }
}

test.describe("proof line breaks", () => {
  test.skip(!process.env.LUS97_PREVIEW, "Run against the isolated pr-preview build")
  test.use({ timezoneId: "UTC", reducedMotion: "reduce" })

  for (const width of [1440, 390, 320]) {
    for (const locale of ["en", "ja"] as const) {
      test(`${width}px ${locale} keeps the mismatch action below the message`, async ({
        page,
      }, testInfo) => {
        await page.setViewportSize({ width, height: width === 1440 ? 1000 : 844 })
        await page.goto(`/?review=proof-mismatch&lang=${locale}`)
        const dialog = page.getByRole("dialog")
        const message = dialog.getByText(cases[2][locale], { exact: true })
        await expect(message).toBeVisible()
        const action = dialog.getByRole("button", { name: copy[locale].mismatch })
        const lines = await renderedLines(message)
        const button = (await action.boundingBox())!
        const sheet = (await dialog.boundingBox())!
        await testInfo.attach("line-breaks", {
          body: JSON.stringify({ lines, button, sheet }),
          contentType: "application/json",
        })
        if (width >= 390) expect.soft(lines.map((line) => line.text)).toEqual([cases[2][locale]])
        expect(button.y).toBeGreaterThanOrEqual(lines.at(-1)!.bottom)
        expect(
          lines.every((line) => line.left >= sheet.x && line.right <= sheet.x + sheet.width),
        ).toBe(true)
        expect(button.x + button.width).toBeLessThanOrEqual(sheet.x + sheet.width)
      })
    }
  }

  for (const width of [390, 320]) {
    test(`${width}px ja keeps the refund date readable`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 844 })
      await page.goto("/?review=held&lang=ja")
      const dialog = page.getByRole("dialog")
      const date = dialog
        .getByText(copy.ja.refundDate, { exact: false })
        .filter({ has: page.locator("time") })
      await expect(date).toBeVisible()
      const lines = await renderedLines(date)
      const sheet = (await dialog.boundingBox())!
      await testInfo.attach("line-breaks", {
        body: JSON.stringify({ lines, sheet }),
        contentType: "application/json",
      })
      if (width === 390) {
        expect(lines).toHaveLength(2)
        const [first, last] = lines
        expect(last.right - last.left, `Final line: ${last.text}`).toBeGreaterThanOrEqual(
          (first.right - first.left) / 2,
        )
      }
      expect(
        lines.every((line) => line.left >= sheet.x && line.right <= sheet.x + sheet.width),
      ).toBe(true)
      expect(await dialog.evaluate((el) => el.scrollWidth)).toBeLessThanOrEqual(sheet.width)
    })
  }
})

for (const width of [1440, 390]) {
  for (const locale of ["en", "ja"] as const) {
    test.describe(`${width}px ${locale}`, () => {
      test.use({ viewport: { width, height: width === 390 ? 844 : 1000 }, timezoneId: "UTC" })
      test.skip(!process.env.LUS97_PREVIEW, "Run against the isolated pr-preview build")
      for (const scenario of cases) {
        test(scenario.mode, async ({ page, baseURL, browserName }, testInfo) => {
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
              await expect(dialog.locator(".result-tier")).toHaveText("Scarce")
              await expect(dialog.locator(".prize-value")).toContainText("demo value")
              if (scenario.mode === "proof" || scenario.mode === "proof-recording") {
                await expect(checks.getByRole("listitem").first()).toContainText(words.recomputed)
              }
              if (scenario.mode === "proof" || scenario.mode === "proof-mismatch") {
                await expect(checks.getByRole("listitem").last()).toContainText(words.owner)
              }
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
            if (scenario.mode === "held") {
              const time = dialog.locator("time")
              await expect(time).toHaveAttribute("datetime", "2027-01-14T12:00:00.000Z")
              const date = await time.innerText()
              await expect(time.locator("..")).toHaveText(
                locale === "ja" ? `${date} ${words.refundDate}` : `${words.refundDate} ${date}`,
              )
            } else {
              await expect(dialog).not.toContainText(words.refundDate)
              await expect(dialog.locator("time")).toHaveCount(0)
            }
          }
          if (scenario.mode === "proof-mismatch") {
            await dialog.getByRole("button", { name: words.mismatch }).click()
            await expect(disclosure).toHaveJSProperty("open", true)
            const output = disclosure.getByText(words.proofFields[3], { exact: true }).locator("..")
            await expect(output).toHaveAttribute("aria-invalid", "true")
            await expect(output).toBeFocused()
          }
          if (scenario.mode === "proof") {
            await expect(disclosure.locator("summary")).toHaveText(words.details)
            await disclosure.locator("summary").click()
            const rows = disclosure.locator("dt")
            await expect(rows).toHaveText(words.proofFields)
            const longValues = disclosure.locator("code[title]")
            const fullValues = [
              ["samp…0001", "sample-vrf-input-000000000000000000000001"],
              ["samp…0002", "sample-public-key-000000000000000000000002"],
              ["samp…0003", "sample-proof-00000000000000000000000000003"],
              ["samp…0004", "sample-output-000000000000000000000000004"],
            ] as const
            await expect(longValues).toHaveText(fullValues.map(([short]) => short))
            for (const [index, [, full]] of fullValues.entries()) {
              await expect(longValues.nth(index)).toHaveAttribute("title", full)
            }
            const stock = disclosure.getByText(words.proofFields[4], { exact: true }).locator("..")
            await expect(stock.locator("dd")).toHaveText(words.stock)
            await expect(stock.getByRole("button")).toHaveCount(0)
            if (browserName === "chromium") {
              await page.context().grantPermissions(["clipboard-read", "clipboard-write"])
              const copy = longValues.first().locator("..").getByRole("button")
              await copy.click()
              await expect(copy).toHaveText(locale === "ja" ? "コピー済み" : "Copied")
              await expect
                .poll(() => page.evaluate(() => navigator.clipboard.readText()))
                .toBe(fullValues[0][1])
            }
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
          expect(traffic).toMatchObject({ errors: [], writes: [], external: [] })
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
          expect(traffic).toMatchObject({ errors: [], writes: [], external: [] })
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
