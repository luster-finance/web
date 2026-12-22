import { expect, test, type Page } from "@playwright/test"

// docs/DESIGN.md (lp's values) as Chromium computes them from the build, at the widths where text decides the fit.
// tests/design-tokens.test.ts checks the source tokens; this checks that labels and headings still fit with the
// installed fonts, so CI's Linux fonts check the fit as well as macOS.
const widths = [1440, 390, 360]
const langs = ["en", "ja"]

// A chip row scrolls sideways (.coin-filters has overflow: auto), so its chips only need to show their whole label.
async function fits(page: Page, selector: string, { scrolls = false } = {}) {
  const boxes = await page.locator(selector).evaluateAll((nodes) =>
    nodes
      .filter((node) => (node as HTMLElement).offsetParent)
      .map((node) => ({
        text: node.textContent?.trim(),
        overflow: node.scrollWidth - node.clientWidth,
        right: node.getBoundingClientRect().right,
      })),
  )
  expect(boxes.length, `${selector} is on the page`).toBeGreaterThan(0)
  const viewport = page.viewportSize()!.width
  for (const box of boxes) {
    expect(box.overflow, `${box.text} fits its box`).toBeLessThanOrEqual(0)
    if (!scrolls)
      expect(box.right, `${box.text} stays inside the viewport`).toBeLessThanOrEqual(viewport)
  }
}

for (const lang of langs)
  for (const width of widths)
    test(`chips, headings and Draw now fit at ${width}px (${lang})`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await page.goto(`/?lang=${lang}`)
      await page.evaluate(() => document.fonts.ready)
      await fits(page, ".machine h1")
      await fits(page, "#m-action .btn-draw")
      const chip = await page
        .locator('.coin-filters .chip:not([data-filter=""])')
        .first()
        .evaluate((node) => {
          const style = getComputedStyle(node)
          return {
            family: style.fontFamily,
            size: style.fontSize,
            transform: style.textTransform,
            spacing: style.letterSpacing,
            padding: [style.paddingLeft, style.paddingRight],
          }
        })
      expect(chip.family).toMatch(/^"Geist Mono"/)
      expect([chip.size, chip.transform, chip.spacing, chip.padding]).toEqual([
        "12px",
        "uppercase",
        "0.96px",
        ["8px", "8px"],
      ])
      await fits(page, ".coin-filters .chip", { scrolls: true })

      await page.goto(`/market?lang=${lang}`)
      await page.evaluate(() => document.fonts.ready)
      await fits(page, ".catalog-head h1")
      await fits(page, ".pack-link .btn")
      await fits(page, ".coin-filters .chip", { scrolls: true })
      expect(
        await page.locator(".catalog-head h1").evaluate((h1) => getComputedStyle(h1).fontSize),
      ).toBe("40px")
    })

test("buttons, focus and cards compute to the DESIGN.md values", async ({ page }) => {
  await page.goto("/?lang=en")
  await page.locator("main").evaluate((main) =>
    main.insertAdjacentHTML(
      "afterbegin",
      `<div id="probe"><button class="btn btn-primary" disabled>Off</button>
        <button class="btn btn-secondary">Second</button></div>`,
    ),
  )
  const disabled = await page
    .locator("#probe .btn-primary")
    .evaluate((button) => [
      getComputedStyle(button).backgroundColor,
      getComputedStyle(button).opacity,
    ])
  expect(disabled, "a disabled primary button takes the secondary fill").toEqual([
    "rgb(110, 106, 96)",
    "1",
  ])
  const secondary = page.locator("#probe .btn-secondary")
  expect(await secondary.evaluate((button) => getComputedStyle(button).paddingLeft)).toBe("16px")
  await secondary.focus()
  await page.keyboard.press("Shift+Tab")
  await page.keyboard.press("Tab")
  expect(
    await secondary.evaluate((button) => [
      getComputedStyle(button).outlineOffset,
      button.matches(":focus-visible"),
    ]),
  ).toEqual(["5px", true])
  const card = page.locator(".prize:not(.sk)").first()
  await expect(card).toBeVisible()
  expect(await card.evaluate((node) => getComputedStyle(node).paddingTop)).toBe("24px")
})

test("a sheet takes the lp modal values", async ({ page }) => {
  await page.goto("/?lang=en")
  await page.evaluate(() => document.fonts.ready)
  for (const [width, expected] of [
    [1440, { width: 600, radius: "16px", border: "1px" }],
    [390, { width: 390, radius: "16px 16px 0px 0px", border: "0px" }],
  ] as const) {
    await page.setViewportSize({ width, height: 900 })
    const sheet = await page.evaluate(() => {
      const dialog = document.createElement("dialog")
      dialog.className = "sheet"
      dialog.textContent = "Probe"
      document.body.append(dialog)
      dialog.showModal()
      const style = getComputedStyle(dialog)
      const backdrop = getComputedStyle(dialog, "::backdrop")
      const result = {
        width: Math.round(dialog.getBoundingClientRect().width),
        background: style.backgroundColor,
        borderColor: style.borderTopColor,
        border: style.borderLeftWidth,
        radius: style.borderRadius,
        blur: backdrop.backdropFilter,
      }
      dialog.close()
      dialog.remove()
      return result
    })
    expect(sheet).toEqual({
      ...expected,
      background: "rgb(246, 244, 238)",
      borderColor: "rgb(227, 223, 212)",
      blur: "blur(4px)",
    })
  }
})

test("reduced motion rests the Luster sweep lit over a hovered primary button", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.goto("/?lang=en")
  await page
    .locator("main")
    .evaluate((main) =>
      main.insertAdjacentHTML(
        "afterbegin",
        `<button id="probe" class="btn btn-primary">On</button>`,
      ),
    )
  const sweep = () =>
    page.locator("#probe").evaluate((button) => {
      const { transform, opacity } = getComputedStyle(button, "::after")
      return { transform, opacity }
    })
  await page.mouse.move(0, 0)
  await expect.poll(sweep).toEqual({ transform: "none", opacity: "0" })
  await page.locator("#probe").hover()
  await expect.poll(sweep).toEqual({ transform: "none", opacity: "0.5" })
})

test("a sheet keeps its panels, menu and full height on the neutral surface", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/?lang=en")
  const colours = await page.evaluate(() => {
    const dialog = document.createElement("dialog")
    dialog.className = "sheet framed-sheet"
    dialog.dataset.sheetFull = ""
    dialog.innerHTML = `<div class="account-menu"></div>
      <div class="quote"><div class="verdict"></div></div>
      <div class="chart-ref"><em>Gacha value</em></div>
      <p class="deposit-balance"><b>0 SOL</b></p>`
    document.body.append(dialog)
    dialog.showModal()
    const background = (selector: string) =>
      getComputedStyle(dialog.querySelector(selector)!).backgroundColor
    const result = {
      menu: background(".account-menu"),
      quote: background(".quote"),
      verdict: background(".verdict"),
      chartLabel: background(".chart-ref em"),
      balanceWeight: getComputedStyle(dialog.querySelector(".deposit-balance b")!).fontWeight,
      topBorder: getComputedStyle(dialog).borderTopWidth,
    }
    dialog.remove()
    return result
  })
  expect(colours).toEqual({
    menu: "rgba(0, 0, 0, 0)",
    quote: "rgb(255, 255, 255)",
    verdict: "rgb(246, 244, 238)",
    chartLabel: "rgb(246, 244, 238)",
    balanceWeight: "400",
    topBorder: "0px",
  })
})
