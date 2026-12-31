import { expect, type Page } from "@playwright/test"

import { markDocument } from "./same-document"
import { openLanguageMenu, openMenu } from "./site-menu"
import { test } from "./test"

const missingPath = "/localized-error-example/missing"
const copy = {
  en: {
    missing: "Page not found",
    market: "Open the market",
    error: "This page couldn’t load",
    recovery: "Reload to try again, or go back.",
    server: "A server error occurred. Reload to try again.",
    description: "This page does not exist on the Luster Devnet demo.",
    reload: "Reload",
    back: "Back",
    language: "English",
  },
  ja: {
    missing: "ページが見つかりません",
    market: "マーケットを開く",
    error: "ページを読み込めませんでした",
    recovery: "再読み込みするか、前のページに戻ってください。",
    server: "サーバーでエラーが発生しました。再読み込みしてください。",
    description: "Luster Devnetのデモにこのページはありません。",
    reload: "再読み込み",
    back: "戻る",
    language: "日本語",
  },
  "zh-CN": {
    missing: "找不到页面",
    market: "打开市场",
    error: "页面加载失败",
    recovery: "请重新加载，或返回上一页。",
    server: "服务器出现错误，请重新加载。",
    description: "Luster Devnet 演示中没有此页面。",
    reload: "重新加载",
    back: "返回",
    language: "简体中文",
  },
  ko: {
    missing: "페이지를 찾을 수 없습니다",
    market: "마켓 열기",
    error: "페이지를 불러올 수 없습니다",
    recovery: "새로고침하거나 이전 페이지로 돌아가세요.",
    server: "서버 오류가 발생했습니다. 새로고침하세요.",
    description: "Luster Devnet 데모에 이 페이지가 없습니다.",
    reload: "새로고침",
    back: "뒤로",
    language: "한국어",
  },
}

async function breakMenu(page: Page, digest?: string) {
  // Like the reporting test, throw from the menu's layout effect on the next real click.
  await page.evaluate((digest) => {
    const focus = Reflect.get(HTMLElement.prototype, "focus") as (options?: FocusOptions) => void
    HTMLElement.prototype.focus = function (options) {
      if (this.matches(".menu-row")) {
        throw Object.assign(new TypeError("Synthetic menu error"), { digest })
      }
      return focus.call(this, options)
    }
  }, digest)
  await openMenu(page)
}

for (const [locale, text] of Object.entries(copy)) {
  test(`missing address uses and switches to ${locale}`, async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: "luster_locale", value: "ja", url: baseURL! }])
    const response = await page.goto(missingPath + "?lang=" + locale)
    expect(response?.status()).toBe(404)
    const title = text.missing + " · Luster Devnet"
    const heading = page.getByRole("heading", { level: 1 })
    await expect(heading, `${locale} heading on direct load`).toHaveText(text.missing, {
      timeout: 5000,
    })
    await expect(page).toHaveTitle(title)
    await expect(page.locator("html")).toHaveAttribute("lang", locale)
    // The 404 response adds its own robots tag beside the page's.
    await expect(page.locator('meta[name="robots"]').last()).toHaveAttribute(
      "content",
      "noindex, follow",
    )
    await expect(page.locator('meta[name="description"]')).toHaveAttribute(
      "content",
      text.description,
    )

    await page.goto(missingPath + "?lang=" + (locale === "en" ? "ja" : "en"))
    await openLanguageMenu(page)
    // Scrolling a clipped row into view during expansion can move it between press and release.
    await page
      .locator("#site-menu-languages:not([inert])")
      .evaluate((list) => Promise.all(list.getAnimations().map((motion) => motion.finished)))
    await page.getByRole("menuitem", { name: text.language, exact: true }).click()
    await expect(page).toHaveURL(missingPath + "?lang=" + locale)
    await expect(heading).toHaveText(text.missing)
    await expect(page).toHaveTitle(title)
    await expect(page.locator("html")).toHaveAttribute("lang", locale)
    await page.getByRole("link", { name: text.market, exact: true }).click()
    await expect(page).toHaveURL("/market?lang=" + locale)
    await expect(page.locator("html")).toHaveAttribute("lang", locale)
    await page.goto(missingPath)
    await expect(heading).toHaveText(text.missing)
    await expect(page.locator("html")).toHaveAttribute("lang", locale)
  })

  test(`global error uses ${locale} and can reload or go back`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: "luster_locale", value: "ja", url: baseURL! }])
    const path = locale === "ja" ? "/profile" : "/profile?lang=" + locale
    await page.emulateMedia({ colorScheme: locale === "ja" ? "dark" : "light" })
    await page.goto("/market?lang=" + locale)
    await page.goto(path)
    await breakMenu(page)
    const heading = page.getByRole("heading", { level: 1 })
    await expect(heading, `${locale} global error heading`).toHaveText(text.error, {
      timeout: 5000,
    })
    await expect(page.locator("html")).toHaveAttribute("lang", locale)
    await expect(page.getByText(text.recovery, { exact: true })).toBeVisible()
    await expect(page.locator("body")).toHaveCSS(
      "background-color",
      locale === "ja" ? "rgb(10, 10, 10)" : "rgb(255, 255, 255)",
    )
    const sameDocument = await markDocument(page)
    await page.getByRole("button", { name: text.reload, exact: true }).click()
    await expect(page).toHaveURL(path)
    await expect(page.locator(".profile h1")).toBeVisible()
    expect(await sameDocument()).toBe(false)
    await breakMenu(page)
    await page.getByRole("button", { name: text.back, exact: true }).click()
    await expect(page).toHaveURL("/market?lang=" + locale)

    await page.goto(path)
    await breakMenu(page, "208")
    await expect(heading).toHaveText(text.error)
    await expect(page.locator("html")).toHaveAttribute("lang", locale)
    await expect(page.getByText(text.server, { exact: true })).toBeVisible()
    await expect(page.getByText("ERROR 208", { exact: true })).toBeVisible()
    await expect(page.getByRole("button", { name: text.back, exact: true })).toHaveCount(0)
    await page.getByRole("button", { name: text.reload, exact: true }).click()
    await expect(page).toHaveURL(path)
    await expect(page.locator(".profile h1")).toBeVisible()
  })
}

test.describe("error page language fallbacks", () => {
  test.use({ locale: "ko-KR" })

  test("missing address and root error use browser language when no choice is saved", async ({
    page,
  }) => {
    await page.goto(missingPath + "?lang=unsupported")
    await expect(page.locator("html")).toHaveAttribute("lang", "ko")
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(copy.ko.missing, {
      timeout: 5000,
    })
    // vinext shows its own error page over a directly opened 404, so break a regular page.
    await page.goto("/profile?lang=unsupported")
    await breakMenu(page)
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(copy.ko.error)
    await expect(page.locator("html")).toHaveAttribute("lang", "ko")
  })

  test("root error falls back to English when settings cannot be read", async ({ page }) => {
    await page.goto("/profile")
    await expect(page.locator(".menu-trigger")).toBeEnabled()
    await page.evaluate(() => {
      // As in a tab opened on this page, Back has no prior page to restore.
      Object.defineProperty(history, "length", { value: 1 })
      for (const [object, key] of [
        [document, "cookie"],
        [navigator, "languages"],
        [navigator, "language"],
      ] as const) {
        Object.defineProperty(object, key, {
          get() {
            throw new Error("Synthetic preference read error")
          },
        })
      }
    })
    await page.context().setOffline(true)
    await breakMenu(page)
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(copy.en.error, {
      timeout: 5000,
    })
    await expect(page.locator("html")).toHaveAttribute("lang", "en")
    await page.context().setOffline(false)
    await page.getByRole("button", { name: copy.en.back, exact: true }).click()
    await expect(page).toHaveURL("/")
  })
})
