import { expect, type Page } from "@playwright/test"

export const openMenu = (page: Page) => page.locator(".menu-trigger").click()

/** Open header panel, when a journey runs at either viewport width. */
export const headerMenu = (page: Page) => page.getByRole("menu", { name: /^(Account|Menu)$/ })

/** The row that opens the languages in place. */
export const languageRow = (page: Page) => page.locator('[aria-controls="site-menu-languages"]')

/** Opens the menu and waits for the language list to finish expanding. */
export async function openLanguageMenu(page: Page) {
  await openMenu(page)
  await languageRow(page).click()
  // Scrolling a clipped row into view during expansion can move it between press and release.
  await page
    .locator("#site-menu-languages:not([inert])")
    .evaluate((list) => Promise.all(list.getAnimations().map((motion) => motion.finished)))
}

export async function pressVisibleMenuControl(page: Page, selector: string, touch: boolean) {
  const box = await page.locator(selector).boundingBox()
  if (!box) throw new Error("Menu control has no visible bounds: " + selector)
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  expect(
    await page.evaluate(
      ({ selector, x, y }) => {
        return Boolean(document.elementFromPoint(x, y)?.closest(selector))
      },
      { selector, x, y },
    ),
    "Menu control must be reachable at its visible center",
  ).toBe(true)
  // Coordinate input avoids the automatic scroll that precedes a Playwright locator click or tap.
  if (touch) await page.touchscreen.tap(x, y)
  else await page.mouse.click(x, y)
}

export async function readMenuPosition(page: Page, phase: string) {
  return page.evaluate((phase) => {
    const root = document.scrollingElement!
    const content = document.querySelector("#content")!
    const active = document.activeElement
    return {
      phase,
      windowY: window.scrollY,
      rootY: root.scrollTop,
      contentScrollY: content.scrollTop,
      viewportY: window.visualViewport?.pageTop ?? window.scrollY,
      contentTop: content.getBoundingClientRect().top,
      filtersTop: content.querySelector(".coin-filters")?.getBoundingClientRect().top ?? null,
      focus: {
        element: active?.tagName,
        className: active?.getAttribute("class"),
        label: active?.getAttribute("aria-label"),
        focusVisible: active?.matches(":focus-visible"),
      },
    }
  }, phase)
}
