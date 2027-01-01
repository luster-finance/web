import { expect, type Page } from "@playwright/test"

import { fixtureWallet } from "../scripts/design-review/data"
import { balances } from "../scripts/pr-preview/purchase-scenarios"
import { message } from "../src/i18n/messages"
import { test } from "./test"

const review = process.env.DESIGN_REVIEW_URL
test.skip(!review, "Requires the read-only design-review Worker")

const profile = (page: Page, lang: string, state = "funded") =>
  page.goto(new URL(`/profile?lang=${lang}&review=${state}`, review).href)
const wallet = (page: Page) => page.locator("#p-wallet")
const toast = (page: Page) => page.locator(".operation-toast")
const walletChanging = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event("design-review:wallet-changing")))

test("a purchase delivered while the wallet is changing is not shown or consumed", async ({
  page,
}) => {
  await page.clock.install()
  await page.goto(new URL("/?lang=en&review=funded&wait=4", review).href)
  const action = page.locator("#m-action")
  await action.locator("button").click()
  await page.getByRole("button", { name: "Approve once", exact: true }).click()
  await expect(action).toHaveAttribute("data-purchase", "sample-1")
  await walletChanging(page)
  await page.clock.runFor(9_000)
  await expect(page.getByRole("dialog", { name: "Open your pack" })).toHaveCount(0)
  await expect(action).not.toHaveAttribute("data-review-seen")
})

test("an open pack closes as soon as its wallet is removed", async ({ page }) => {
  await page.goto(new URL("/?lang=en&review=opening", review).href)
  const pack = page.getByRole("dialog", { name: "Open your pack" })
  await expect(pack).toBeVisible()
  await walletChanging(page)
  await expect(pack).toHaveCount(0)
  await expect(page.locator(".result-card")).toHaveCount(0)
})

test("an open pack survives a ready change for the same wallet", async ({ page }) => {
  await page.goto(new URL("/?lang=en&review=opening", review).href)
  const pack = page.getByRole("dialog", { name: "Open your pack" })
  await expect(pack).toBeVisible()
  for (const ready of [false, true]) {
    await page.evaluate(
      (detail) => document.dispatchEvent(new CustomEvent("design-review:wallet-ready", { detail })),
      ready,
    )
    await expect(pack).toBeVisible()
  }
  await pack.getByRole("button", { name: "Skip" }).click()
  await expect(page.locator(".result-card")).toBeVisible()
})

test("a refund from the removed wallet never produces a toast", async ({ page }) => {
  await page.clock.install()
  await page.goto(new URL("/?lang=en&review=funded&ending=refunded&wait=4", review).href)
  const action = page.locator("#m-action button")
  await action.click()
  await page.getByRole("button", { name: "Approve once", exact: true }).click()
  await expect(page.locator("#m-action")).toHaveAttribute("data-purchase-step", "refunding")
  await walletChanging(page)
  await page.clock.runFor(10_000)
  await expect(toast(page)).toHaveCount(0)
})

test("the display while the wallet is being decided", async ({ page }) => {
  await profile(page, "en", "history")
  const pull = page.locator("#p-pulls .rows li").getByRole("button")
  await expect(pull).toBeVisible()
  const button = await pull.elementHandle()
  await walletChanging(page)
  await expect(pull).toHaveCount(0)
  await button.evaluate((element) => element.dispatchEvent(new MouseEvent("click")))
  await expect(page.locator("dialog[open] .result-card")).toHaveCount(0)
})

async function openAccountCopy(page: Page, name: string) {
  const avatar = page.locator(".account-trigger")
  const menu = page.locator("#account-menu-panel")
  const copy = menu.getByRole("menuitem", { name, exact: true })
  await expect(avatar).toBeVisible()
  await avatar.focus()
  await page.keyboard.press("ArrowDown")
  await expect(copy).toBeFocused()
  return { avatar, menu, copy }
}

async function expectClipboard(page: Page, address: string) {
  await page.evaluate(() => {
    const input = document.createElement("input")
    input.id = "verify-clipboard"
    const host = document.querySelector("dialog[open]") ?? document.body
    host.append(input)
  })
  const input = page.locator("#verify-clipboard")
  try {
    await input.focus()
    await page.keyboard.press("ControlOrMeta+V")
    await expect(input).toHaveValue(address)
    await input.fill("Clipboard verification")
    await input.selectText()
    await page.keyboard.press("ControlOrMeta+C")
  } finally {
    await input.evaluate((element) => element.remove())
  }
}

for (const locale of [
  {
    lang: "en",
    copy: "Copy address",
    add: "Add SOL",
    copied: "Address copied",
    failed: "Copy failed",
  },
  {
    lang: "ja",
    copy: "アドレスをコピー",
    add: "SOL を入れる",
    copied: "アドレスをコピーしました",
    failed: "コピーできませんでした",
  },
]) {
  test(`Profile and Add SOL copy the complete address in ${locale.lang}`, async ({
    browserName,
    context,
    page,
    isMobile,
  }) => {
    if (browserName === "chromium") {
      await context.grantPermissions(["clipboard-read", "clipboard-write"], {
        origin: new URL(review!).origin,
      })
    }
    await page.setViewportSize(
      isMobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
    )
    await profile(page, locale.lang)
    const copy = wallet(page).getByRole("button", { name: locale.copy, exact: true })
    const explorer = wallet(page).getByRole("link", { name: /^US51.*ELFx/ })
    await expect(explorer).toHaveAttribute("href", new RegExp(fixtureWallet))
    await expect(explorer).toHaveAttribute("target", "_blank")
    await explorer.focus()
    await page.keyboard.press("Tab")
    await expect(copy).toBeFocused()
    await expect(copy).toHaveCSS("width", "40px")
    await expect(copy).toHaveCSS("height", "40px")
    await expect(copy).toHaveCSS("outline-width", "2px")
    await expect(copy).toHaveCSS("outline-offset", "5px")

    await page.keyboard.press("Enter")
    await expect(copy).toBeFocused()
    await expect(toast(page).getByRole("status")).toContainText(locale.copied)
    await expect(toast(page).getByRole("status")).toContainText("US51…ELFx")
    await expect(copy).toHaveAttribute("data-copied", "")
    await expect(copy).not.toHaveAttribute("data-copied", "", { timeout: 3000 })
    await expectClipboard(page, fixtureWallet)

    await wallet(page).getByRole("button", { name: locale.add, exact: true }).click()
    const sheet = page.getByRole("dialog", { name: locale.add, exact: true })
    const filled = sheet.getByRole("button", { name: locale.copy, exact: true })
    await expect(sheet.locator(".deposit-address code")).toHaveText(fixtureWallet)
    await expect(sheet.locator(".deposit-address code")).not.toBeVisible()
    await filled.focus()
    await page.keyboard.press("Space")
    await expect(filled).toBeFocused()
    await expect(filled).toHaveAttribute("data-copied", "")
    await expectClipboard(page, fixtureWallet)
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: () => Promise.reject(new DOMException("Denied", "NotAllowedError")) },
      })
    })
    await filled.focus()
    await page.keyboard.press("Enter")
    await expect(sheet.locator(".deposit-copy-status").filter({ visible: true })).toHaveText(
      locale.failed,
    )
    await expect(filled).toBeFocused()
    await expect(filled).not.toHaveAttribute("data-copied", "")
    await expect(sheet.locator(".deposit-address code")).toBeVisible()
    expect(await page.evaluate(() => document.getSelection()?.toString())).toBe(fixtureWallet)
  })

  test(`Account copies the complete address and returns to the avatar in ${locale.lang}`, async ({
    browserName,
    context,
    isMobile,
    page,
  }) => {
    if (browserName === "chromium") {
      await context.grantPermissions(["clipboard-read", "clipboard-write"], {
        origin: new URL(review!).origin,
      })
    }
    await page.setViewportSize(
      isMobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
    )
    await profile(page, locale.lang)
    const { avatar, menu, copy } = await openAccountCopy(page, locale.copy)
    await expect(copy).toHaveCSS("width", "40px")
    await expect(copy).toHaveCSS("height", "40px")

    await page.keyboard.press(locale.lang === "en" ? "Enter" : "Space")
    await expect(menu).toBeHidden()
    await expect(avatar).toBeFocused()
    await expect(avatar).toHaveAttribute("aria-expanded", "false")
    const status = toast(page).getByRole("status")
    await expect(status).toContainText(locale.copied)
    await expect(status).toContainText("US51…ELFx")
    await expectClipboard(page, fixtureWallet)
  })

  test(`Account keeps the copy row usable after clipboard failure in ${locale.lang}`, async ({
    isMobile,
    page,
  }) => {
    await page.setViewportSize(
      isMobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
    )
    await page.clock.install()
    await page.addInitScript((lang) => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value:
          lang === "en"
            ? undefined
            : { writeText: () => Promise.reject(new DOMException("Denied", "NotAllowedError")) },
      })
    }, locale.lang)
    await profile(page, locale.lang)
    const { menu, copy } = await openAccountCopy(page, locale.copy)
    await page.keyboard.press(locale.lang === "en" ? "Space" : "Enter")

    const failure = toast(page).getByRole("alert").filter({ hasText: locale.failed })
    await expect(failure).toContainText(fixtureWallet)
    await expect(menu).toBeVisible()
    await expect(copy).toBeFocused()
    await expect(copy).not.toHaveAttribute("data-copied", "")
    await page.clock.runFor(8500)
    await expect(failure).toBeVisible()
    await page.keyboard.press("ArrowDown")
    await expect(menu.getByRole("menuitem", { name: locale.add, exact: true })).toBeFocused()
  })
}

test("Account discards a pending copy when the wallet changes", async ({ isMobile, page }) => {
  await page.setViewportSize(isMobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 })
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: () => {
          const pending = Promise.withResolvers<void>()
          Object.assign(window, { finishAccountCopy: pending.resolve })
          return pending.promise
        },
      },
    })
  })
  await profile(page, "en", "result")
  const { menu, copy } = await openAccountCopy(page, "Copy address")
  await page.keyboard.press("Enter")
  await expect.poll(() => page.evaluate(() => "finishAccountCopy" in window)).toBe(true)
  await page.evaluate(() => document.dispatchEvent(new Event("design-review:switch-wallet")))
  // The menu stays open and shows the new wallet.
  await expect(menu).toContainText("cGf")
  await expect(wallet(page).locator(".wallet-id").getByRole("link")).toHaveAttribute(
    "href",
    /cGfHiC/,
  )
  await expect(copy).toBeFocused()

  await page.evaluate(() => {
    ;(window as unknown as { finishAccountCopy: () => void }).finishAccountCopy()
  })
  await expect(toast(page)).toHaveCount(0)
  await expect(menu).toBeVisible()
  await expect(copy).toBeFocused()
})

for (const lang of ["en", "ja"] as const) {
  test(`guest Profile keeps the description, sign-in and tabs in place at 390px (${lang})`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const scripts = Promise.withResolvers<void>()
    await page.route("**/_next/static/chunks/*.js", async (route) => {
      await scripts.promise
      await route.continue()
    })
    const signIn = wallet(page).getByRole("button", { name: message("Sign in", lang), exact: true })
    const description = wallet(page).locator(".wallet-sub")
    const descriptionText = message("Sign in with email, Google or a Solana wallet.", lang)
    const tabs = page.locator(".profile .tabs")
    const geometry = async () => ({
      description: await description.boundingBox(),
      signIn: await signIn.boundingBox(),
      tabs: await tabs.boundingBox(),
    })
    try {
      await page.goto(new URL(`/profile?lang=${lang}&review=guest`, review).href, {
        waitUntil: "commit",
      })
      await expect(tabs).toHaveCSS("display", "flex")
      // The shell already knows the visitor is signed out while the new Profile module is pending.
      await page.evaluate(() => (document.documentElement.dataset.session = "out"))
      await expect(description).toBeVisible()
      await expect(description).toHaveText(descriptionText)
      await expect(signIn).toBeVisible()
      await expect(signIn).toBeDisabled()
      await page.evaluate(() =>
        Promise.race([document.fonts.ready, new Promise((resolve) => setTimeout(resolve, 1500))]),
      )
      const before = await geometry()

      scripts.resolve()
      await expect(signIn).toBeEnabled()
      await expect(description).toBeVisible()
      await expect(description).toHaveText(descriptionText)
      await expect(tabs).toBeVisible()
      const after = await geometry()
      await testInfo.attach("guest Profile geometry", {
        body: JSON.stringify({ before, after }, null, 2),
        contentType: "application/json",
      })
      for (const element of ["description", "signIn", "tabs"] as const) {
        expect(after[element], element).toEqual(before[element])
      }
    } finally {
      scripts.resolve()
    }
  })
}

const needed = balances.short.lamports + 1
const balanceSamples: {
  lamports: number | null
  display: string
  primary: "Add SOL" | "Draw now"
  lang: "en" | "ja"
  narrow?: number
}[] = [
  { lamports: 0, display: "0.0000 SOL", primary: "Add SOL", narrow: 320, lang: "en" },
  {
    lamports: Number.MAX_SAFE_INTEGER,
    display: "9007199.2547 SOL",
    primary: "Draw now",
    lang: "en",
  },
  { lamports: null, display: "— SOL", primary: "Draw now", lang: "en" },
  ...(["en", "ja"] as const).flatMap(
    (lang) =>
      [
        // Rounded display is the same, while the primary action still follows the exact balance.
        { lamports: needed - 1, display: "0.0035 SOL", primary: "Add SOL", narrow: 360, lang },
        { lamports: needed, display: "0.0035 SOL", primary: "Draw now", lang },
      ] as const,
  ),
]

for (const sample of balanceSamples) {
  const { lang } = sample
  test(`Profile keeps control geometry when the balance is ${sample.lamports} (${lang})`, async ({
    page,
    isMobile,
  }) => {
    const width = isMobile ? (sample.narrow ?? 390) : 1440
    await page.setViewportSize({ width, height: isMobile ? 844 : 1000 })
    const reply = Promise.withResolvers<void>()
    await page.route("**/api/design-rpc?**", async (route) => {
      const { method } = route.request().postDataJSON() as { method: string }
      if (method !== "getBalance") return route.continue()
      await reply.promise
      if (sample.lamports === null) return route.fulfill({ status: 503 })
      await route.fulfill({ json: { result: { value: sample.lamports } } })
    })
    try {
      await profile(page, lang)
      const add = wallet(page).getByRole("button", { name: message("Add SOL", lang), exact: true })
      const draw = wallet(page).getByRole("link", { name: message("Draw now", lang), exact: true })
      await expect(add).toBeEnabled()
      await expect(add).toHaveClass(/btn-secondary/)
      await expect(draw).toHaveClass(/btn-secondary/)
      const geometry = () =>
        Promise.all([wallet(page).boundingBox(), add.boundingBox(), draw.boundingBox()])
      const before = await geometry()
      reply.resolve()
      await expect(wallet(page).locator(".wallet-balance")).toHaveText(sample.display)
      await expect(sample.primary === "Add SOL" ? add : draw).toHaveClass(/btn-primary/)
      await expect(sample.primary === "Add SOL" ? draw : add).toHaveClass(/btn-secondary/)
      expect(await geometry()).toEqual(before)
      expect(await wallet(page).evaluate((card) => card.scrollWidth)).toBeLessThanOrEqual(width)
    } finally {
      reply.resolve()
    }
  })
}

// The cost row and the wallet card use the same answer, so an amount in the row has also reached the card.
const costRead = async (page: Page) => {
  const fee = page.locator("#profile-draw-cost .draw-cost-fee")
  await expect(fee.locator(".sk")).toHaveCount(0)
  await expect(fee).toHaveText(/^≈/)
}

for (const [arrives, costReads] of [
  ["before the balance", 1],
  ["from an earlier visit", 0],
  ["after the balance", 1],
  ["on its second read", 2],
] as const)
  test(`Profile keeps a missing balance actionable when the cost arrives ${arrives}`, async ({
    page,
  }) => {
    const retried = arrives === "on its second read"
    if (retried) await page.clock.install()
    if (arrives === "from an earlier visit") {
      await profile(page, "en")
      await costRead(page)
    }
    const costReply = Promise.withResolvers<void>()
    const balanceReply = Promise.withResolvers<void>()
    const recoveryReply = Promise.withResolvers<void>()
    const reads = { cost: 0, balance: 0 }
    await page.route("**/api/design-rpc?**", async (route) => {
      const { method } = route.request().postDataJSON() as { method: string }
      if (method === "getMinimumBalanceForRentExemption") {
        const first = ++reads.cost === 1
        await costReply.promise
        return retried && first ? route.fulfill({ status: 503 }) : route.continue()
      }
      if (method !== "getBalance") return route.continue()
      if (++reads.balance === 1) {
        await balanceReply.promise
        return route.fulfill({ status: 503 })
      }
      await recoveryReply.promise
      return route.fulfill({ json: { result: { value: 0 } } })
    })
    try {
      await profile(page, "en")
      const fee = page.locator("#profile-draw-cost .draw-cost-fee")
      const balance = wallet(page).locator(".wallet-balance")
      const add = wallet(page).getByRole("button", { name: "Add SOL", exact: true })
      const draw = wallet(page).getByRole("link", { name: "Draw now", exact: true })
      const missing = async () => {
        await expect(balance).toHaveText("— SOL", { timeout: 2000 })
        await expect(draw).toHaveClass(/btn-primary/)
        await expect(add).toHaveClass(/btn-secondary/)
      }
      if (arrives === "before the balance") costReply.resolve()
      if (arrives === "before the balance" || arrives === "from an earlier visit")
        await costRead(page)
      else await expect(fee.locator(".sk")).toBeVisible()
      await expect(balance.locator(".sk")).toHaveText("— SOL")

      balanceReply.resolve()
      await missing()
      costReply.resolve()
      if (retried) {
        await expect(fee).toHaveText("—")
        await missing()
        await page.clock.fastForward(5_000)
      }
      await costRead(page)
      await missing()
      await page.evaluate(() => document.dispatchEvent(new Event("luster-balance")))
      await missing()

      await add.click()
      recoveryReply.resolve()
      await expect(balance).toHaveText("0.0000 SOL")
      await expect(balance.locator(".sk")).toHaveCount(0)
      await expect(add).toHaveClass(/btn-primary/)
      await expect(draw).toHaveClass(/btn-secondary/)
      expect(reads.cost).toBe(costReads)
    } finally {
      costReply.resolve()
      balanceReply.resolve()
      recoveryReply.resolve()
    }
  })

test("Profile shows a balance again when it reads the same after a failure", async ({ page }) => {
  let failing = false
  await page.route("**/api/design-rpc?**", (route) =>
    failing && route.request().postDataJSON().method === "getBalance"
      ? route.fulfill({ status: 503 })
      : route.continue(),
  )
  await page.clock.install()
  await profile(page, "en")
  const balance = wallet(page).locator(".wallet-balance")
  const draw = wallet(page).getByRole("link", { name: "Draw now", exact: true })
  await expect(balance).toHaveText("0.4200 SOL")
  const menu = page.locator("#main-navigation")
  await menu.getByRole("link", { name: "Market", exact: true }).click()
  await expect(page).toHaveURL(/\/market/)
  await expect(page.locator("[data-route-skeleton]")).toHaveCount(0)

  // The answer from the first visit is no longer reused, so the second visit reads again.
  failing = true
  await page.clock.fastForward(4000)
  await menu.getByRole("link", { name: "Profile", exact: true }).click()
  await expect(balance).toHaveText("— SOL")
  await expect(draw).toHaveClass(/btn-primary/)

  failing = false
  await wallet(page).getByRole("button", { name: "Add SOL", exact: true }).click()
  await expect(balance).toHaveText("0.4200 SOL")
  await expect(draw).toHaveClass(/btn-primary/)
})

for (const failure of ["RPC failure", "timeout"] as const)
  test(`Add SOL ${failure} clears Profile and menu balances until the same amount is verified again`, async ({
    page,
  }) => {
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let failing = false
    await page.clock.install()
    await page.route("**/api/design-rpc?**", async (route) => {
      if (route.request().postDataJSON().method !== "getBalance" || !failing)
        return route.fallback()
      started.resolve()
      if (failure === "timeout") await release.promise
      await route.fulfill({ status: 503 }).catch(() => {})
    })
    try {
      await profile(page, "en")
      const balance = wallet(page).locator(".wallet-balance")
      const add = wallet(page).getByRole("button", { name: "Add SOL", exact: true })
      const sheet = page.getByRole("dialog", { name: "Add SOL" })
      const amount = sheet.locator(".deposit-balance b")
      const check = sheet.getByRole("button", { name: "Check balance" })
      const status = sheet.locator(".deposit-status")
      await expect(balance).toHaveText("0.4200 SOL")
      await add.click()
      await expect(amount).toHaveText("0.4200 SOL")
      failing = true
      await check.click()
      await started.promise
      if (failure === "timeout") await page.clock.fastForward(6_100)
      await expect(status).toHaveText(
        failure === "timeout"
          ? "Balance check timed out. Try again."
          : "Could not read the balance. Try again.",
      )
      await expect(amount).toHaveText("— SOL")
      await expect(balance).toHaveText("— SOL")
      await expect(balance.locator(".sk")).toHaveCount(0)
      release.resolve()

      await sheet.getByRole("button", { name: "Back to page" }).click()
      const avatar = page.getByRole("button", { name: "Account", exact: true })
      await avatar.click()
      const menuBalance = page.locator("#account-balance")
      await expect(menuBalance).toHaveText("— SOL")
      await expect(menuBalance.locator(".sk")).toHaveCount(0)
      failing = false
      await page.getByRole("menuitem", { name: "Add SOL", exact: true }).click()
      await expect(amount).toHaveText("0.4200 SOL")
      await expect(balance).toHaveText("0.4200 SOL")
      await sheet.getByRole("button", { name: "Back to page" }).click()
      await avatar.click()
      await expect(menuBalance).toHaveText("0.4200 SOL")
    } finally {
      release.resolve()
    }
  })

test("a second Add SOL failure discards the older menu balance", async ({ page }) => {
  const oldReply = Promise.withResolvers<void>()
  const recovery = Promise.withResolvers<void>()
  let reads = 0
  await page.route("**/api/design-rpc?**", async (route) => {
    if (route.request().postDataJSON().method !== "getBalance") return route.fallback()
    const read = ++reads
    if (read === 2 || read === 4) return route.fulfill({ status: 503 })
    if (read === 3) await oldReply.promise
    if (read === 5) await recovery.promise
    return route.fulfill({ json: { result: { value: 420_000_000 } } })
  })
  try {
    await profile(page, "en")
    const balance = wallet(page).locator(".wallet-balance")
    const avatar = page.getByRole("button", { name: "Account", exact: true })
    const menuBalance = page.locator("#account-balance")
    const sheet = page.getByRole("dialog", { name: "Add SOL" })
    const failed = sheet.getByText("Could not read the balance. Try again.")
    const back = sheet.getByRole("button", { name: "Back to page" })
    await expect(balance).toHaveText("0.4200 SOL")
    await wallet(page).getByRole("button", { name: "Add SOL", exact: true }).click()
    await expect(failed).toBeVisible()
    await expect(balance).toHaveText("— SOL")
    await back.click()

    await avatar.click()
    await expect(menuBalance).toHaveText("— SOL")
    await expect.poll(() => reads).toBe(3)
    await page.getByRole("menuitem", { name: "Add SOL", exact: true }).click()
    await expect(failed).toBeVisible()
    await expect(balance).toHaveText("— SOL")

    const oldSuccess = page.waitForResponse(
      (response) =>
        response.url().includes("/api/design-rpc?") &&
        response.request().postDataJSON()?.method === "getBalance" &&
        response.ok(),
    )
    oldReply.resolve()
    await (await oldSuccess).finished()
    await back.click()
    await avatar.click()
    await expect
      .poll(async () => ({
        reads,
        profile: await balance.textContent(),
        menu: await menuBalance.textContent(),
      }))
      .toEqual({ reads: 5, profile: "— SOL", menu: "— SOL" })

    recovery.resolve()
    await expect(balance).toHaveText("0.4200 SOL")
    await expect(menuBalance).toHaveText("0.4200 SOL")
  } finally {
    oldReply.resolve()
    recovery.resolve()
  }
})

for (const next of ["checking again", "reopening the Account menu"] as const)
  test(`a late Add SOL success keeps the newer shared balance when ${next}`, async ({ page }) => {
    if (next === "reopening the Account menu") await page.clock.setFixedTime(Date.now())
    const profileReply = Promise.withResolvers<void>()
    const sheetReply = Promise.withResolvers<void>()
    let reads = 0
    await page.route("**/api/design-rpc?**", async (route) => {
      if (route.request().postDataJSON().method !== "getBalance") return route.fallback()
      const read = ++reads
      if (read === 1) await profileReply.promise
      if (read === 2) await sheetReply.promise
      const value = [420_000_000, 999_000_000, 500_000_000][read - 1]
      await route.fulfill({ json: { result: { value } } })
    })
    try {
      await profile(page, "en")
      const balance = wallet(page).locator(".wallet-balance")
      await expect.poll(() => reads).toBe(1)
      await wallet(page).getByRole("button", { name: "Add SOL", exact: true }).click()
      const sheet = page.getByRole("dialog", { name: "Add SOL" })
      const amount = sheet.locator(".deposit-balance b")
      const status = sheet.locator(".deposit-status")
      const check = sheet.getByRole("button", { name: "Check balance" })
      const back = sheet.getByRole("button", { name: "Back to page" })
      await expect.poll(() => reads).toBe(2)
      profileReply.resolve()
      await expect(balance).toHaveText("0.4200 SOL")
      sheetReply.resolve()
      await expect(check).not.toHaveAttribute("aria-disabled", "true")
      await expect(amount).toHaveText("0.4200 SOL")
      await expect(status).toBeEmpty()
      await expect(balance).toHaveText("0.4200 SOL")

      if (next === "checking again") {
        await check.click()
        await expect(status).toHaveText("Balance increased by 0.08 SOL.")
        await expect(amount).toHaveText("0.5000 SOL")
        await expect(balance).toHaveText("0.5000 SOL")
      } else {
        await back.click()
        await page.getByRole("button", { name: "Account", exact: true }).click()
        await expect(page.locator("#account-balance")).toHaveText("0.4200 SOL")
        expect(reads).toBe(2)
      }
    } finally {
      profileReply.resolve()
      sheetReply.resolve()
    }
  })

for (const [failure, value, sheetAmount, profileAmount] of [
  ["RPC failure", 0, "0.0000 SOL", "0.0000 SOL"],
  ["timeout", 123_000_000, "0.1230 SOL", "0.1230 SOL"],
] as const)
  test(`a late Add SOL ${failure} shows the balance just verified on Profile`, async ({ page }) => {
    if (failure === "timeout") await page.clock.install()
    const profileReply = Promise.withResolvers<void>()
    const sheetReply = Promise.withResolvers<void>()
    let reads = 0
    await page.route("**/api/design-rpc?**", async (route) => {
      if (route.request().postDataJSON().method !== "getBalance") return route.fallback()
      const read = ++reads
      if (read === 1) await profileReply.promise
      if (read === 2) {
        await sheetReply.promise
        return route.fulfill({ status: 503 }).catch(() => {})
      }
      return route.fulfill({
        json: { result: { value: read === 1 ? value : value + 100_000_000 } },
      })
    })
    try {
      await profile(page, "en")
      const balance = wallet(page).locator(".wallet-balance")
      await expect.poll(() => reads).toBe(1)
      await wallet(page).getByRole("button", { name: "Add SOL", exact: true }).click()
      const sheet = page.getByRole("dialog", { name: "Add SOL" })
      const status = sheet.locator(".deposit-status")
      const check = sheet.getByRole("button", { name: "Check balance" })
      await expect.poll(() => reads).toBe(2)
      profileReply.resolve()
      await expect(balance).toHaveText(profileAmount)
      await expect(balance.locator(".sk")).toHaveCount(0)
      if (failure === "timeout") await page.clock.fastForward(6100)
      sheetReply.resolve()

      await expect(check).not.toHaveAttribute("aria-disabled", "true")
      await expect(status).toBeEmpty()
      await expect(sheet.locator(".deposit-balance b")).toHaveText(sheetAmount)
      await expect(balance).toHaveText(profileAmount)

      await check.click()
      await expect(status).toHaveText("Balance increased by 0.1 SOL.")
      expect(reads).toBe(3)
    } finally {
      profileReply.resolve()
      sheetReply.resolve()
    }
  })

test("Add SOL verifies a balance after an earlier Profile read fails", async ({ page }) => {
  await page.clock.setFixedTime(Date.now())
  const profileReply = Promise.withResolvers<void>()
  const sheetReply = Promise.withResolvers<void>()
  let reads = 0
  await page.route("**/api/design-rpc?**", async (route) => {
    if (route.request().postDataJSON().method !== "getBalance") return route.fallback()
    if (++reads === 1) {
      await profileReply.promise
      return route.fulfill({ status: 503 })
    }
    await sheetReply.promise
    return route.fulfill({ json: { result: { value: 999_000_000 } } })
  })
  try {
    await profile(page, "en")
    const balance = wallet(page).locator(".wallet-balance")
    await expect.poll(() => reads).toBe(1)
    await wallet(page).getByRole("button", { name: "Add SOL", exact: true }).click()
    const sheet = page.getByRole("dialog", { name: "Add SOL" })
    const check = sheet.getByRole("button", { name: "Check balance" })
    await expect.poll(() => reads).toBe(2)
    profileReply.resolve()
    await expect(balance).toHaveText("— SOL")
    sheetReply.resolve()
    await expect(check).not.toHaveAttribute("aria-disabled", "true")
    await expect(sheet.locator(".deposit-balance b")).toHaveText("0.9990 SOL")
    await expect(sheet.locator(".deposit-status")).toBeEmpty()
    await expect(balance).toHaveText("0.9990 SOL")

    await sheet.getByRole("button", { name: "Back to page" }).click()
    await page.getByRole("button", { name: "Account", exact: true }).click()
    await expect(page.locator("#account-balance")).toHaveText("0.9990 SOL")
    expect(reads).toBe(2)
  } finally {
    profileReply.resolve()
    sheetReply.resolve()
  }
})

test("a late Profile failure keeps the balance just verified in Add SOL", async ({ page }) => {
  const started = Promise.withResolvers<void>()
  const oldReply = Promise.withResolvers<void>()
  let reads = 0
  await page.route("**/api/design-rpc?**", async (route) => {
    if (route.request().postDataJSON().method !== "getBalance") return route.fallback()
    if (++reads === 1) {
      started.resolve()
      await oldReply.promise
      return route.fulfill({ status: 503 })
    }
    return route.fulfill({ json: { result: { value: 123_000_000 } } })
  })
  try {
    await profile(page, "en")
    await started.promise
    await wallet(page).getByRole("button", { name: "Add SOL" }).click()
    const sheet = page.getByRole("dialog", { name: "Add SOL" })
    const balance = wallet(page).locator(".wallet-balance")
    await expect(sheet.locator(".deposit-balance b")).toHaveText("0.1230 SOL")
    await expect(balance).toHaveText("0.1230 SOL")
    const failure = page.waitForResponse(
      (response) => response.url().includes("/api/design-rpc?") && response.status() === 503,
    )
    oldReply.resolve()
    await (await failure).finished()
    await sheet.getByRole("button", { name: "Back to page" }).click()
    await expect(sheet).toHaveCount(0)
    await expect(balance).toHaveText("0.1230 SOL")
  } finally {
    oldReply.resolve()
  }
})

for (const [exit, fails] of [
  ["closing the sheet", false],
  ["leaving the page", false],
  ["leaving the page", true],
  ["changing wallets", false],
  ["changing wallets", true],
] as const)
  test(`an Add SOL ${fails ? "failure" : "response"} after ${exit} cannot replace the visible balance`, async ({
    page,
  }) => {
    let hold = false
    const started = Promise.withResolvers<void>()
    const reply = Promise.withResolvers<void>()
    const delivered = Promise.withResolvers<void>()
    await page.route("**/api/design-rpc?**", async (route) => {
      const { method, params } = route.request().postDataJSON()
      if (method !== "getBalance") return route.fallback()
      if (exit === "changing wallets" && params[0] !== fixtureWallet)
        return route.fulfill({ json: { result: { value: 91_502_295 } } })
      if (!hold) return route.fallback()
      hold = false
      started.resolve()
      await reply.promise
      await route
        .fulfill(fails ? { status: 503 } : { json: { result: { value: 999_000_000 } } })
        .catch(() => {})
      delivered.resolve()
    })
    try {
      await profile(page, "en", exit === "changing wallets" ? "result" : "funded")
      const balance = wallet(page).locator(".wallet-balance")
      const menu = page.locator("#main-navigation")
      if (exit === "leaving the page") {
        await menu.getByRole("link", { name: "Market", exact: true }).click()
        await expect(page).toHaveURL(/\/market/)
        await menu.getByRole("link", { name: "Profile", exact: true }).click()
        await expect(page).toHaveURL(/\/profile/)
      }
      await expect(balance).toHaveText("0.4200 SOL")
      hold = true
      await wallet(page).getByRole("button", { name: "Add SOL" }).click()
      const sheet = page.getByRole("dialog", { name: "Add SOL" })
      await started.promise
      if (exit === "closing the sheet") await sheet.getByRole("button", { name: "Close" }).click()
      else if (exit === "leaving the page") {
        await page.goBack()
        await expect(page).toHaveURL(/\/market/)
      } else
        await page.evaluate(() => document.dispatchEvent(new Event("design-review:switch-wallet")))
      await expect(sheet).toHaveCount(0)
      reply.resolve()
      await delivered.promise
      if (exit === "leaving the page") {
        await menu.getByRole("link", { name: "Profile", exact: true }).click()
        await expect(page).toHaveURL(/\/profile/)
      }
      await expect(balance).toHaveText(exit === "changing wallets" ? "0.0915 SOL" : "0.4200 SOL")
    } finally {
      reply.resolve()
    }
  })

for (const failure of ["already shown", "still on its way"] as const)
  test(`Profile drops the previous wallet's balance failure, ${failure}, when the wallet changes`, async ({
    page,
  }) => {
    const oldReply = Promise.withResolvers<void>()
    const newReply = Promise.withResolvers<void>()
    const oldRead = Promise.withResolvers<void>()
    await page.route("**/api/design-rpc?**", async (route) => {
      const { method, params } = route.request().postDataJSON() as {
        method: string
        params: unknown[]
      }
      if (method !== "getBalance") return route.continue()
      if (params[0] === fixtureWallet) {
        oldRead.resolve()
        await oldReply.promise
        return route.fulfill({ status: 503 })
      }
      await newReply.promise
      return route.continue()
    })
    try {
      await profile(page, "en", "result")
      await oldRead.promise
      const balance = wallet(page).locator(".wallet-balance")
      const oldResponse = page.waitForResponse(
        (response) => response.url().includes("/api/design-rpc?") && response.status() === 503,
      )
      if (failure === "already shown") {
        oldReply.resolve()
        await expect(balance).toHaveText("— SOL")
      }
      await page.evaluate(() => document.dispatchEvent(new Event("design-review:switch-wallet")))
      await expect(wallet(page).locator(".wallet-id a")).not.toHaveAttribute(
        "href",
        new RegExp(fixtureWallet),
      )
      oldReply.resolve()
      await (await oldResponse).finished()
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)))
      await expect(balance.locator(".sk")).toHaveText("— SOL")
      newReply.resolve()
      await expect(balance).toHaveText("0.4200 SOL")
      await expect(wallet(page).getByRole("link", { name: "Draw now" })).toHaveClass(/btn-primary/)
    } finally {
      oldReply.resolve()
      newReply.resolve()
    }
  })

test("Profile discards an old copy result and hides wallet data after Account signs out", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const pending = Promise.withResolvers<void>()
    Object.assign(window, { finishCopy: pending.resolve })
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: () => pending.promise },
    })
  })
  await profile(page, "en", "history")
  await expect(page.locator("#p-pulls .rows").getByRole("button")).toBeVisible()
  await page.getByRole("radio", { name: "Coins", exact: true }).focus()
  await page.keyboard.press("Space")
  await expect(page.locator("#p-coins button.prize")).toBeVisible()
  await expect(wallet(page).getByRole("button", { name: "Sign out" })).toHaveCount(0)
  await wallet(page).getByRole("button", { name: "Copy address" }).click()
  await page.getByRole("button", { name: "Account", exact: true }).click()
  await page.getByRole("menuitem", { name: "Sign out" }).click()
  await expect(page.locator(".account .sign-in")).toBeVisible()
  await expect(wallet(page)).toContainText("Not signed in")
  await expect(wallet(page).getByRole("button", { name: "Copy address" })).toHaveCount(0)
  await expect(page.locator("#p-coins .prize, #p-pulls .rows li")).toHaveCount(0)
  await page.evaluate(() => {
    ;(window as unknown as { finishCopy: () => void }).finishCopy()
  })
  await expect(toast(page)).toHaveCount(0)
})

test("clears a visible Profile copy failure when Account signs out", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined })
  })
  await profile(page, "en", "history")
  await wallet(page).getByRole("button", { name: "Copy address" }).click()
  await expect(toast(page).getByRole("alert")).toContainText(fixtureWallet)
  await page.getByRole("button", { name: "Account", exact: true }).click()
  await page.getByRole("menuitem", { name: "Sign out" }).click()
  await expect(page.locator(".account .sign-in")).toBeVisible()
  await expect(toast(page).getByText(fixtureWallet, { exact: true })).toHaveCount(0, {
    timeout: 1000,
  })
})

test("clears visible Add SOL and Account copy feedback when the wallet changes", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async () => {} },
    })
  })
  await profile(page, "en", "result")
  const { copy } = await openAccountCopy(page, "Copy address")
  await copy.press("Enter")
  await expect(toast(page).getByRole("status")).toContainText("US51…ELFx")
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined })
  })
  await wallet(page).getByRole("button", { name: "Add SOL" }).click()
  const sheet = page.getByRole("dialog", { name: "Add SOL" })
  await sheet.getByRole("button", { name: "Copy address" }).click()
  await expect(sheet.locator(".deposit-copy-status").filter({ visible: true })).toHaveText(
    "Copy failed",
  )
  const started = Promise.withResolvers<void>()
  const reply = Promise.withResolvers<void>()
  await expect(sheet.getByRole("button", { name: "Check balance" })).toBeEnabled()
  await page.route("**/api/design-rpc?*", async (route) => {
    const { id, method, params } = route.request().postDataJSON()
    if (method !== "getBalance" || params[0] !== fixtureWallet) return route.fallback()
    started.resolve()
    await reply.promise
    await route
      .fulfill({ json: { jsonrpc: "2.0", id, result: { value: 999_000_000 } } })
      .catch(() => {})
  })
  try {
    await sheet.getByRole("button", { name: "Check balance" }).click()
    await started.promise
    await page.evaluate(() => document.dispatchEvent(new Event("design-review:switch-wallet")))
    await expect(sheet).toHaveCount(0)
    reply.resolve()
    await expect(toast(page).filter({ hasText: /Copy failed|Address copied/ })).toHaveCount(0)
    await wallet(page).getByRole("button", { name: "Add SOL" }).click()
    await expect(sheet.locator(".deposit-address code")).toHaveText(
      "cGfHiC6Kgg3FpFZvgwGcswsCRtp4aBP2fzuXRQPizuN",
    )
    await expect(sheet.locator(".deposit-balance b")).toHaveText("0.4200 SOL")
  } finally {
    reply.resolve()
  }
})

test("Draw now leads to the existing Add SOL sheet for an empty wallet", async ({ page }) => {
  await profile(page, "en", "empty")
  // The placeholder of the balance has the same text, and is there before the page answers a press.
  await expect(wallet(page).locator(".wallet-balance .sk")).toHaveCount(0)
  await expect(wallet(page)).toContainText("0.0000 SOL")
  await wallet(page).getByRole("link", { name: "Draw now", exact: true }).click()
  await expect(page).toHaveURL(new URL("/?lang=en", review).href)
  await expect(page.getByRole("dialog", { name: "Add SOL", exact: true })).toBeVisible()
})
