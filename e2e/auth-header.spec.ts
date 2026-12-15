import { expect, test, type BrowserContext, type Page } from "@playwright/test"

const review = process.env.DESIGN_REVIEW_URL
test.skip(!review, "Requires the separate read-only design-review Worker")

const visit = (page: Page, state: string, lang: "en" | "ja", path = "/") =>
  page.goto(new URL(path + `?lang=${lang}&review=${state}`, review).href, {
    waitUntil: "commit",
  })

function fixturePages(context: BrowserContext) {
  let activePage: Page | undefined
  return async () => {
    // Review states are independent fixtures. Avoid replacing a running document in WebKit.
    await activePage?.close()
    activePage = await context.newPage()
    return activePage
  }
}

for (const lang of ["en", "ja"] as const) {
  test(`shared header and wallet entry keep their geometry in ${lang}`, async ({
    context,
    isMobile,
  }) => {
    const newPage = fixturePages(context)
    const openState = async (state: string, width: number) => {
      const page = await newPage()
      await page.setViewportSize({ width, height: isMobile ? 844 : 1000 })
      await visit(page, state, lang)
      return page
    }
    const wallet = (page: Page) => page.locator("#header-deposit")
    const sheet = (page: Page) =>
      page.getByRole("dialog", { name: lang === "en" ? "Add SOL" : "SOL を入れる" })
    const buttons = async (page: Page) =>
      page
        .locator(
          ".bar .brand, #header-deposit, .account, .account > :is(button,.sk-pill), #main-navigation, main",
        )
        .evaluateAll((nodes) =>
          nodes.map((element) => {
            const { x, y, width } = element.getBoundingClientRect()
            return [
              x,
              y,
              width,
              element.matches("main") ? 0 : element.getBoundingClientRect().height,
            ]
          }),
        )
    for (const width of isMobile ? [390, 360] : [1440]) {
      const signedOut = await openState("auth-out", width)
      await expect(signedOut.locator(".account .sign-in")).toHaveText(
        lang === "en" ? "SIGN IN" : "ログイン",
      )
      await expect(wallet(signedOut)).toBeEnabled()
      const guest = await buttons(signedOut)
      const loading = await openState("auth-loading", width)
      const account = loading.locator(".account")
      await expect(wallet(loading)).toBeEnabled()
      await expect(account).toHaveAttribute("aria-busy", "true")
      await expect(account.locator(".sk-pill")).toHaveAttribute("aria-hidden", "true")
      expect(await buttons(loading)).toEqual(guest)
      const restoring = await openState("restoring", width)
      await expect(wallet(restoring)).toBeEnabled()
      await wallet(restoring).click()
      await expect(sheet(restoring)).toBeVisible()
      await expect(restoring.locator(".account-trigger .data")).toHaveText(
        isMobile ? /^.{3}….{3}$/ : /^.{4}….{4}$/,
      )
      expect(await buttons(restoring)).toEqual(guest)
      await restoring.keyboard.press("Escape")
      await expect(sheet(restoring)).toBeHidden()
      await expect(wallet(restoring)).toBeFocused()
      const page = await openState("auth-bridge-late", width)
      await wallet(page).click()
      await expect(sheet(page)).toBeVisible()
      await expect(sheet(page)).toHaveCount(1)
      await page.keyboard.press("Escape")
      await expect(sheet(page)).toBeHidden()
      await expect(wallet(page)).toBeFocused()
      if (isMobile) {
        const nav = page.locator("#main-navigation")
        await expect(nav).toBeVisible()
        await page.evaluate(() => scrollTo(0, 2000))
        const bottom = (await page.locator("#draw-bar").boundingBox())!
        expect(bottom.y + bottom.height).toBeLessThanOrEqual((await nav.boundingBox())!.y)
        await nav.locator('a[data-locale-path="/market"]').click()
        await expect(nav.locator('a[data-locale-path="/market"]')).toHaveAttribute(
          "aria-current",
          "page",
        )
        await page.locator("#menu-toggle").click()
        await expect(page.locator("#header-menu .pref-trigger")).toBeVisible()
        await expect(page.locator("#header-menu").getByRole("link")).toHaveCount(0)
      }
    }
  })

  test(`operation failures show once and remain operable in a sheet in ${lang}`, async ({
    context,
  }) => {
    const newPage = fixturePages(context)
    let page = await newPage()
    const openPayment = async (
      state: "quote-error" | "payment-error",
      failure?: "balance" | "unconfirmed",
    ) => {
      const url = new URL("/", review)
      url.search = new URLSearchParams({ pay: "1", review: state, lang }).toString()
      if (failure) url.searchParams.set("failure", failure)
      page = await newPage()
      await page.goto(url.href)
    }
    const toast = () => page.locator(".operation-toast")
    const failure = (en: string, ja: string) =>
      expect(toast().getByRole("alert")).toHaveText(lang === "en" ? en : ja)
    const retry = () => toast().getByRole("button", { name: lang === "en" ? "Retry" : "もう一度" })
    const close = () => toast().getByRole("button", { name: lang === "en" ? "Close" : "閉じる" })
    await visit(page, "auth-error", lang)
    const wallet = page.locator("#header-deposit")
    await expect(wallet).toBeEnabled()
    await wallet.focus()
    await expect(wallet).toBeFocused()
    await page.keyboard.press("Enter")
    await failure("Couldn’t sign in.", "ログインできませんでした")
    await expect(toast()).toHaveCount(1)
    await expect(wallet).toBeFocused()
    await retry().click()
    await expect(
      page.getByRole("dialog", { name: lang === "en" ? "Add SOL" : "SOL を入れる" }),
    ).toBeVisible()
    await expect(toast()).toHaveCount(0)

    page = await newPage()
    await visit(page, "logout-error", lang)
    const member = page.locator(".account-trigger")
    await member.click()
    await page.getByRole("menuitem", { name: lang === "en" ? "Sign out" : "ログアウト" }).click()
    await failure("Couldn’t sign out.", "ログアウトできませんでした")
    await expect(member).toBeVisible()
    await retry().click()
    await expect(page.locator(".account .sign-in")).toBeVisible()
    await expect(toast()).toHaveCount(0)

    await openPayment("quote-error")
    const sheet = () => page.locator("dialog[open]")
    await expect(toast()).toHaveCount(0)
    await sheet().locator(".quote button").click()
    await failure("Couldn’t get a quote.", "見積もりを取得できませんでした")
    await expect(sheet().locator(".operation-toast")).toBeVisible()
    await retry().focus()
    await page.keyboard.press("Enter")
    await failure("Couldn’t get a quote.", "見積もりを取得できませんでした")
    await expect(toast()).toHaveCount(1)
    await close().click()
    await expect(toast()).toHaveCount(0)
    await expect(sheet()).toBeVisible()

    await openPayment("payment-error")
    await sheet().getByRole("button", { name: "Simulate payment" }).click()
    await failure("Payment didn’t go through.", "支払いを完了できませんでした")
    await expect(sheet().locator(".operation-toast")).toBeVisible()
    await expect(sheet().locator('.wallet-status[data-tone="warn"]')).toHaveCount(0)
    await retry().click()
    await failure("Payment didn’t go through.", "支払いを完了できませんでした")
    await expect(toast()).toHaveCount(1)
    await expect(sheet().locator('.wallet-status[data-tone="warn"]')).toHaveCount(0)
    await close().focus()
    await page.keyboard.press("Enter")
    await expect(toast()).toHaveCount(0)

    await openPayment("payment-error", "balance")
    await sheet().getByRole("button", { name: "Simulate payment" }).click()
    await expect(sheet().locator(".wallet-status")).toHaveText(
      lang === "en"
        ? "Your balance is too low, so no payment or draw happened."
        : "残高が不足しています。支払いも抽選も行われていません。",
    )
    await expect(toast()).toHaveCount(0)

    await openPayment("payment-error", "unconfirmed")
    const check = sheet().getByRole("button", {
      name: lang === "en" ? "Check payment status" : "支払い状況を確認",
    })
    await check.click()
    await failure(
      "We couldn’t confirm the payment. Check payment status.",
      "支払い結果を確認できませんでした。支払い状況を確認してください。",
    )
    await expect(retry()).toHaveCount(0)
    await expect(check).toBeEnabled()
    await expect(sheet().locator('.wallet-status[data-tone="warn"]')).toHaveCount(0)

    page = await newPage()
    await visit(page, "draw-error", lang)
    const draw = page.locator("#m-action button")
    await draw.click()
    await page.getByRole("button", { name: /Cancel|キャンセル/ }).click()
    await expect(toast()).toHaveCount(0)
    await draw.click()
    await page.getByRole("button", { name: /Approve|承認/ }).click()
    await failure("Couldn’t complete the draw.", "ガチャを引けませんでした")
    await expect(toast()).toHaveCount(1)
    await page.locator('#main-navigation a[data-locale-path="/market"]').click()
    await expect(page).toHaveURL(/\/market/)
    await expect(toast()).toHaveCount(1)
  })
}
