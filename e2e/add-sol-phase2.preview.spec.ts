import { expect, type Page } from "@playwright/test"

import { fixtureWallet } from "../scripts/design-review/data"
import { test } from "./test"

const origin = process.env.PR_PREVIEW_URL
test.skip(!origin, "Requires the isolated PR preview")

async function openFromMenu(page: Page, label: string) {
  const opener = page.locator(".account-trigger")
  await opener.click()
  await page
    .locator("#account-menu-panel")
    .getByRole("menuitem", { name: label, exact: true })
    .click()
  return opener
}

const labels = {
  en: {
    sheet: "Add SOL",
    target: "Target network",
    unconfirmed: "The network selected in your wallet is unconfirmed.",
    setup: "Wallet setup guide",
    profile: "Check connection in Profile",
    copy: "Copy address",
    back: "Back to page",
    backToDraw: "Back to draw",
    check: "Check balance",
    retry: "Check again",
    micro: "<0.0001 SOL",
    reached: "return to the draw",
    otherAccount: "choose a different account from the recipient",
    guide: "Get test SOL",
    faucet: "Open Faucet",
  },
  ja: {
    sheet: "SOL を入れる",
    target: "対象ネットワーク",
    unconfirmed: "ウォレットで選択中のネットワークは未確認です。",
    setup: "ウォレットの設定手順",
    profile: "マイページで接続を再確認",
    copy: "アドレスをコピー",
    back: "元の画面に戻る",
    backToDraw: "抽選に戻る",
    check: "残高を確認",
    retry: "再確認",
    micro: "0.0001 SOL未満",
    reached: "抽選に戻れます",
    otherAccount: "受取先とは別の口座を選びます",
    guide: "テスト用SOLの入手方法",
    faucet: "Faucetを開く",
  },
} as const

for (const [lang, text] of Object.entries(labels)) {
  test(`the ${lang} external guide and embedded methods remain usable to the sheet footer`, async ({
    page,
  }) => {
    await page.goto(`${origin}/?purchase=ready&balance=short&wallet=phantom&lang=${lang}`)
    const opener = await openFromMenu(page, text.sheet)
    const dialog = page.getByRole("dialog", { name: text.sheet, exact: true })
    await expect(dialog.locator(".deposit-chain")).toContainText(text.target)
    await expect(dialog.locator(".deposit-chain")).toContainText("Solana Devnet")
    await expect(dialog).toContainText(text.unconfirmed)
    const setup = dialog.getByRole("link", { name: text.setup })
    await setup.scrollIntoViewIfNeeded()
    await expect(setup).toBeInViewport()
    await expect(setup).toHaveAttribute("href", /^https:\/\/help\.phantom\.com\//)
    const profile = dialog.getByRole("link", { name: text.profile })
    await profile.scrollIntoViewIfNeeded()
    await expect(profile).toBeInViewport()
    await expect(profile).toHaveAttribute("href", /^\/profile/)
    await expect(dialog.getByRole("button", { name: text.copy })).toHaveCount(0)
    await expect(dialog).not.toContainText(fixtureWallet)
    await expect(
      dialog.locator("canvas, code, input, a[href^='solana:'], a[href*='browse/']"),
    ).toHaveCount(0)
    await expect(dialog.locator(".deposit-requirement")).toHaveCount(0)
    const back = dialog.getByRole("button", { name: text.back, exact: true })
    await back.scrollIntoViewIfNeeded()
    await expect(back).toBeInViewport()
    await back.click()
    await expect(opener).toBeFocused()

    await openFromMenu(page, text.sheet)
    await profile.click()
    await expect(page).toHaveURL(/\/profile(?:\?|$)/)
    await expect(dialog).toHaveCount(0)

    await page.goto(`${origin}/?purchase=ready&balance=short&login=email&lang=${lang}`)
    const draw = page.locator("#m-action > button")
    await draw.click()
    await expect(dialog).toContainText(text.otherAccount)
    await dialog.getByRole("button", { name: text.guide }).click()
    const faucet = dialog.getByRole("link", { name: text.faucet })
    await faucet.scrollIntoViewIfNeeded()
    await expect(faucet).toBeInViewport()
    await expect(faucet).toHaveAttribute("href", "https://faucet.solana.com/")
    await dialog.getByRole("button", { name: text.backToDraw }).click()
    await expect(draw).toBeFocused()
    await expect(page.locator("#m-action")).toHaveAttribute("data-signatures", "0")
  })
}

test("a lamport short reads naturally in the Chinese Draw sheet", async ({ page }) => {
  await page.goto(`${origin}/?purchase=ready&balance=short&wallet=external&lang=zh-CN`)
  await page.locator("#m-action > button").click()
  const dialog = page.getByRole("dialog", { name: "存入 SOL" })
  await expect(dialog.locator(".deposit-requirement p")).toHaveText("抽取还差 不到 0.0001 SOL")
})

test("Profile and Add SOL show the same current balance for the same fixture account", async ({
  page,
}) => {
  let lamports: number | null
  await page.route("**/api/design-rpc?*", (route) => {
    const { id, method, params } = route.request().postDataJSON()
    if (method !== "getBalance") return route.fallback()
    expect(params).toEqual([fixtureWallet, { commitment: "confirmed" }])
    if (lamports === null) return route.fulfill({ status: 503 })
    return route.fulfill({ json: { jsonrpc: "2.0", id, result: { value: lamports } } })
  })
  for (const [value, label] of [
    [91_502_295, "0.0915 SOL"],
    [10_000_000, "0.0100 SOL"],
    [0, "0.0000 SOL"],
    [null, "— SOL"],
  ] as const) {
    lamports = value
    await page.goto(`${origin}/profile?purchase=ready&login=email&lang=ja`)
    const profile = page.locator("#p-wallet")
    const current = profile.locator(".wallet-balance")
    await expect(current).not.toHaveClass(/\bsk\b/)
    await expect(current).toHaveText(label)
    await profile.getByRole("button", { name: "SOL を入れる", exact: true }).click()
    const dialog = page.getByRole("dialog", { name: "SOL を入れる" })
    await expect(dialog.locator(".deposit-balance b")).toHaveText(label, { timeout: 5_000 })
    if (lamports === null)
      await expect(dialog.getByRole("button", { name: "再確認" })).toBeEnabled()
  }
})

for (const [lang, text] of Object.entries(labels)) {
  test(`the ${lang} Draw sheet distinguishes a lamport short, the threshold, and a funded balance`, async ({
    page,
  }) => {
    await page.clock.install()
    let balance: number | null = 3_499_999
    const writes: string[] = []
    await page.route("**/api/gacha/**", (route) => {
      if (route.request().method() === "POST") writes.push(new URL(route.request().url()).pathname)
      return route.fallback()
    })
    await page.route("**/api/design-rpc?*", (route) => {
      const { id, method, params } = route.request().postDataJSON()
      if (method === "sendTransaction") writes.push(method)
      if (method !== "getBalance") return route.fallback()
      expect(params).toEqual([fixtureWallet, { commitment: "confirmed" }])
      if (balance === null) return route.fulfill({ status: 503 })
      return route.fulfill({ json: { jsonrpc: "2.0", id, result: { value: balance } } })
    })
    await page.goto(`${origin}/?purchase=ready&balance=short&wallet=external&lang=${lang}`)
    const draw = page.locator("#m-action > button")
    await draw.click()
    const dialog = page.getByRole("dialog", { name: text.sheet })
    await expect(dialog).toContainText(text.micro, { timeout: 5_000 })
    await expect(dialog.locator(".deposit-balance b")).toHaveText("0.0035 SOL")
    const check = dialog.getByRole("button", { name: text.check })
    balance = 3_400_000
    await check.click()
    await expect(dialog.locator(".deposit-requirement")).toContainText("0.0001 SOL")
    await expect(dialog.locator(".deposit-requirement")).not.toContainText(text.micro)

    balance = null
    await check.click()
    await expect(dialog.locator(".deposit-balance b")).toHaveText("— SOL")
    await expect(dialog.locator(".deposit-requirement")).not.toContainText("0.0001 SOL")
    balance = 3_500_000
    await dialog.getByRole("button", { name: text.retry }).click()
    await expect(dialog.locator(".deposit-status")).toContainText(text.reached)
    await expect(dialog.locator(".deposit-requirement")).not.toContainText("0.0001 SOL")
    await dialog.getByRole("button", { name: text.backToDraw }).press("Enter")
    await expect(draw).toBeFocused()
    const action = page.locator("#m-action")
    const approval = page.getByRole("dialog", { name: "Simulated wallet approval" })
    await page.clock.fastForward(1_000)
    await expect(action).toHaveAttribute("data-purchase-step", "ready")
    await expect(action).toHaveAttribute("data-signatures", "0")
    expect(await action.getAttribute("data-purchase")).toBeNull()
    await expect(approval).toHaveCount(0)
    expect(writes).toEqual([])

    await draw.press("Enter")
    await expect(approval).toBeVisible()
    await expect(action).toHaveAttribute("data-signatures", "1")
    await page.clock.fastForward(1_000)
    await expect(action).toHaveAttribute("data-signatures", "1")
    expect(await action.getAttribute("data-purchase")).toBeNull()
    expect(writes).toEqual([])
  })
}
