import { expect, type Page } from "@playwright/test"

import { fixtureWallet } from "../scripts/design-review/data"
import { test } from "./test"

const origin = process.env.PR_PREVIEW_URL
test.skip(!origin, "Requires the isolated PR preview")

const account = (page: Page) => page.getByRole("button", { name: "Account", exact: true })
const draw = (page: Page) => page.locator("#m-action > button")
const sheet = (page: Page) => page.getByRole("dialog", { name: "Add SOL", exact: true })
const check = (page: Page) =>
  sheet(page).getByRole("button", { name: /^(Check balance|Check again)$/ })

async function visit(page: Page, params: Record<string, string> = {}) {
  await page.goto(
    `${origin}/?${new URLSearchParams({ purchase: "ready", balance: "empty", login: "email", lang: "en", ...params })}`,
  )
}

async function openMenuDeposit(page: Page) {
  await account(page).click()
  await page.getByRole("menuitem", { name: "Add SOL", exact: true }).click()
}

test("a Draw balance check can fail, time out, stay short, and return without approval", async ({
  page,
}) => {
  await page.clock.install()
  let answer: number | "hang" | "error" = 3_499_999
  let reads = 0
  let writes = 0
  const stopped = Promise.withResolvers<void>()
  await page.route("**/api/gacha/**", (route) => {
    if (route.request().method() === "POST") writes++
    return route.fallback()
  })
  await page.route("**/api/design-rpc?*", async (route) => {
    const { id, method, params } = route.request().postDataJSON()
    if (method !== "getBalance") return route.fallback()
    expect(params).toEqual([fixtureWallet, { commitment: "confirmed" }])
    reads++
    if (answer === "error") return route.fulfill({ status: 429 })
    if (answer === "hang") {
      await stopped.promise
      return route.abort()
    }
    return route.fulfill({ json: { jsonrpc: "2.0", id, result: { value: answer } } })
  })
  try {
    await visit(page)
    await draw(page).click()
    await expect(sheet(page)).toContainText("You need <0.0001 SOL more to draw.")
    const status = sheet(page).locator(".deposit-status")
    answer = "error"
    let next = reads + 1
    await check(page).click()
    await expect(status).toHaveText("Could not read the balance. Try again.")
    await expect(sheet(page)).not.toContainText("more to draw")
    await page.clock.fastForward(7_000)
    expect(reads).toBe(next)

    answer = "hang"
    next = reads + 1
    await check(page).focus()
    await page.keyboard.press("Enter")
    await expect(status).toHaveText("Checking balance…")
    await expect.poll(() => reads).toBe(next)
    await page.keyboard.press("Enter")
    await page.clock.fastForward(6_100)
    await expect(status).toHaveText("Balance check timed out. Try again.")
    expect(reads).toBe(next)
    await expect(check(page)).toBeFocused()
    stopped.resolve()

    answer = 2_000_000
    await check(page).click()
    await expect(status).toHaveText("You still need more SOL to draw.")
    await expect(sheet(page)).toContainText("You need 0.0015 SOL more to draw.")

    answer = 3_500_000
    next = reads + 1
    // Exercise both events the browser can deliver when switching back from the Faucet tab.
    await page.evaluate(() => {
      document.dispatchEvent(new Event("visibilitychange"))
      window.dispatchEvent(new Event("focus"))
    })
    await expect(status).toHaveText("Balance increased. You can return to the draw.")
    expect(reads).toBe(next)
    const back = sheet(page).getByRole("button", { name: "Back to draw" })
    await back.focus()
    await page.keyboard.press("Enter")
    await expect(sheet(page)).toHaveCount(0)
    await expect(draw(page)).toBeFocused()
    await expect(draw(page)).toHaveText("Draw now")
    expect(await page.locator("#m-action").getAttribute("data-signatures")).toBe("0")
    expect(writes).toBe(0)

    await openMenuDeposit(page)
    await expect(sheet(page)).not.toContainText("to draw")
    await sheet(page).getByRole("button", { name: "Back to page" }).click()
    await expect(sheet(page)).toHaveCount(0)
    await expect(account(page)).toBeFocused()
    await draw(page).click()
    await expect(page.getByRole("dialog", { name: "Open your pack" })).toBeVisible()
    await expect(page.locator("#m-action")).toHaveAttribute("data-signatures", "1")
    expect(writes).toBe(0)
  } finally {
    stopped.resolve()
  }
})

test("the first successful check after an unreadable opening balance sets the comparison", async ({
  page,
}) => {
  let failed = true
  let lamports = 5_000_000
  await page.route("**/api/design-rpc?*", (route) => {
    const { id, method } = route.request().postDataJSON()
    if (method !== "getBalance") return route.fallback()
    if (failed) return route.fulfill({ status: 503 })
    return route.fulfill({ json: { jsonrpc: "2.0", id, result: { value: lamports } } })
  })
  await visit(page)
  await openMenuDeposit(page)
  const status = sheet(page).locator(".deposit-status")
  await expect(status).toHaveText("Could not read the balance. Try again.")
  failed = false
  await check(page).click()
  await expect(status).toHaveText("Balance updated.")
  await expect(sheet(page)).toContainText("0.0050 SOL")
  await expect(sheet(page)).not.toContainText(/increase|arrived|success/i)
  await check(page).click()
  await expect(status).toHaveText("No balance increase yet. Check your sending wallet.")
  lamports = 6_000_000
  await check(page).click()
  await expect(status).toHaveText("Balance increased by 0.001 SOL.")
})

for (const [lang, labels] of Object.entries({
  en: [
    "Add SOL",
    "Luster wallet",
    "Get test SOL",
    "Copy address",
    "Check balance",
    "Open Faucet",
    "Copy failed",
    "Address copied",
  ],
  ja: [
    "SOL を入れる",
    "Lusterウォレット",
    "テスト用SOLの入手方法",
    "アドレスをコピー",
    "残高を確認",
    "Faucetを開く",
    "コピーできませんでした",
    "アドレスをコピーしました",
  ],
  "zh-CN": [
    "存入 SOL",
    "Luster 钱包",
    "获取测试 SOL",
    "复制地址",
    "查询余额",
    "打开水龙头",
    "复制失败",
    "已复制地址",
  ],
  ko: [
    "SOL 입금",
    "Luster 지갑",
    "테스트용 SOL 받기",
    "주소 복사",
    "잔액 확인",
    "파우셋 열기",
    "복사 실패",
    "주소를 복사했습니다",
  ],
})) {
  test(`the localized ${lang} Faucet guide copies the trading address and opens only on a press`, async ({
    context,
    page,
  }) => {
    const [add, wallet, guide, copy, balance, faucet, failed, copied] = labels as [
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
    ]
    const copiedValues: string[] = []
    await page.exposeFunction("recordDepositCopy", (value: string) => {
      copiedValues.push(value)
      return copiedValues.length > 1
    })
    await page.addInitScript(() => {
      const record = (
        window as unknown as { recordDepositCopy: (value: string) => Promise<boolean> }
      ).recordDepositCopy
      Object.defineProperty(navigator, "clipboard", {
        value: {
          async writeText(value: string) {
            if (!(await record(value))) throw new DOMException("Denied", "NotAllowedError")
          },
        },
      })
    })
    const faucetRequests: string[] = []
    await context.route("https://faucet.solana.com/**", (route) => {
      faucetRequests.push(route.request().method())
      return route.fulfill({ body: "Isolated Faucet fixture" })
    })
    await visit(page, { lang, login: lang === "ja" ? "google" : "email" })
    await page.locator(".account-trigger").click()
    await page.getByRole("menuitem", { name: add, exact: true }).click()
    const dialog = page.getByRole("dialog", { name: add, exact: true })
    await expect(dialog).toContainText(wallet)
    await expect(dialog.getByRole("button", { name: balance, exact: true })).toBeVisible()
    await expect(dialog).toContainText("Solana Devnet")
    const clipboard = dialog.getByRole("button", { name: copy, exact: true })
    await clipboard.click()
    await expect(dialog.locator(".deposit-copy-status").filter({ visible: true })).toHaveText(
      failed,
    )
    await expect(dialog.getByText(fixtureWallet, { exact: true }).first()).toBeVisible()
    await clipboard.click()
    await expect(page.getByRole("status").filter({ hasText: copied })).toBeVisible()
    await dialog.getByRole("button", { name: guide }).click()
    await clipboard.click()
    await expect.poll(() => copiedValues).toEqual([fixtureWallet, fixtureWallet, fixtureWallet])
    await expect(dialog.locator(".deposit-copy-status").filter({ visible: true })).toHaveText(
      copied,
    )
    expect(faucetRequests).toEqual([])
    const link = dialog.getByRole("link", { name: new RegExp(faucet) })
    await expect(link).toHaveAttribute("rel", "noopener noreferrer")
    await expect(link).toHaveAttribute("target", "_blank")
    const popup = context.waitForEvent("page")
    await link.click()
    const tab = await popup
    await expect(tab).toHaveURL("https://faucet.solana.com/")
    await expect(tab.locator("body")).toHaveText("Isolated Faucet fixture")
    expect(faucetRequests).toEqual(["GET"])
    await tab.close()
  })
}

for (const [lang, title, notice, back] of [
  ["en", "Add SOL", "The network selected in your wallet is unconfirmed.", "Back to page"],
  ["ja", "SOL を入れる", "ウォレットで選択中のネットワークは未確認です。", "元の画面に戻る"],
  ["zh-CN", "存入 SOL", "尚未确认你的钱包中当前选择的网络。", "返回原页面"],
  [
    "ko",
    "SOL 입금",
    "지갑에서 선택한 네트워크는 아직 확인되지 않았습니다.",
    "이전 화면으로 돌아가기",
  ],
] as const)
  test(`the localized ${lang} external guide omits a sending address`, async ({ page }) => {
    await visit(page, { lang, login: "wallet", wallet: "external" })
    const opener = page.locator(".account-trigger")
    await opener.click()
    await page.getByRole("menuitem", { name: title, exact: true }).click()
    const dialog = page.getByRole("dialog", { name: title, exact: true })
    await expect(dialog).toContainText(notice)
    await expect(dialog.getByRole("link")).toHaveAttribute("href", /^\/profile/)
    await expect(dialog.locator("code, details, input")).toHaveCount(0)
    await dialog.getByRole("button", { name: back, exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(opener).toBeFocused()
  })
