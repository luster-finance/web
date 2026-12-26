import { expect, type Page } from "@playwright/test"

import { test } from "./test"

// docs/DESIGN.md (lp's values) as Chromium computes them from the build, at the widths where text decides the fit.
// Labels and headings must fit with the installed fonts, so CI's Linux fonts check the fit as well as macOS.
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
    [1440, { width: "600px", radius: "16px", border: "1px" }],
    // Linux Chromium keeps room for a scrollbar at this width, so the sheet fills what is left beside it.
    [390, { width: "full", radius: "16px 16px 0px 0px", border: "0px" }],
  ] as const) {
    await page.setViewportSize({ width, height: 900 })
    const sheet = await page.evaluate(() => {
      const dialog = document.createElement("dialog")
      dialog.className = "sheet"
      dialog.textContent = "Probe"
      document.body.append(dialog)
      dialog.showModal()
      const screen = document.createElement("div")
      screen.style.cssText = "position: fixed; inset: 0"
      document.body.append(screen)
      const full = screen.getBoundingClientRect().width
      screen.remove()
      const style = getComputedStyle(dialog)
      const backdrop = getComputedStyle(dialog, "::backdrop")
      const result = {
        width:
          dialog.getBoundingClientRect().width === full
            ? "full"
            : `${dialog.getBoundingClientRect().width}px`,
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
      blur: "none",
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
      <div class="tile"></div>
      <div class="chart-ref"><em>Gacha value</em></div>
      <p class="notice">Plain</p><p class="notice error">Failed</p>
      <p class="deposit-balance"><b>0 SOL</b></p>`
    document.body.append(dialog)
    dialog.showModal()
    const background = (selector: string) =>
      getComputedStyle(dialog.querySelector(selector)!).backgroundColor
    const result = {
      menu: background(".account-menu"),
      tile: background(".tile"),
      chartLabel: background(".chart-ref em"),
      notice: background(".notice:not(.error)"),
      error: background(".notice.error"),
      balanceWeight: getComputedStyle(dialog.querySelector(".deposit-balance b")!).fontWeight,
      topBorder: getComputedStyle(dialog).borderTopWidth,
    }
    dialog.remove()
    return result
  })
  expect(colours).toEqual({
    menu: "rgba(0, 0, 0, 0)",
    tile: "rgb(255, 255, 255)",
    chartLabel: "rgb(246, 244, 238)",
    notice: "rgb(255, 255, 255)",
    error: "rgb(251, 243, 240)",
    balanceWeight: "400",
    topBorder: "0px",
  })
})

for (const lang of ["en", "ja", "zh-CN", "ko"])
  test(`coin chips are wide pills that take presses over 44px (${lang})`, async ({ page }) => {
    // Tall enough that nothing fixed to the bottom covers the row.
    await page.setViewportSize({ width: 390, height: 1400 })
    for (const path of ["/", "/market"]) {
      await page.goto(`${path}?lang=${lang}`)
      await page.evaluate(() => document.fonts.ready)
      const row = page.locator(".coin-filters")
      const chips = await row.locator(".chip").evaluateAll((nodes) =>
        nodes.map((node) => {
          const { left, top, width, height } = node.getBoundingClientRect()
          const x = left + width / 2
          const hit = (y: number) => document.elementFromPoint(x, y) === node
          const inView = x > 0 && x < innerWidth
          return {
            text: node.textContent,
            height,
            ratio: width / height,
            // 6px above and below the pill still press it; 8px away does not.
            pressed: !inView || (hit(top - 5.5) && hit(top + height + 5.5)),
            contained: !inView || (!hit(top - 8) && !hit(top + height + 8)),
          }
        }),
      )
      expect(chips.length).toBeGreaterThan(2)
      for (const chip of chips) {
        expect(chip, `${path} ${chip.text}`).toMatchObject({
          height: 32,
          pressed: true,
          contained: true,
        })
        expect(chip.ratio, `${path} ${chip.text} is wider than tall`).toBeGreaterThanOrEqual(1.35)
      }
      // The row takes the 44px it always has: the margins give back the room its focus ring needs.
      expect(
        await row.evaluate((node) => {
          const { marginTop, marginLeft, paddingLeft } = getComputedStyle(node)
          return [
            node.getBoundingClientRect().height + 2 * parseFloat(marginTop),
            parseFloat(marginLeft) + parseFloat(paddingLeft),
          ]
        }),
      ).toEqual([44, 0])
    }
  })

// The ring reaches 7px past its control. Every side must stay inside each box that clips it, and nothing may fade it.
const ringRoom = (page: Page) =>
  page.evaluate(() => {
    const target = document.activeElement!
    const { outlineOffset, outlineWidth } = getComputedStyle(target)
    const reach = parseFloat(outlineOffset) + parseFloat(outlineWidth)
    const box = target.getBoundingClientRect()
    const clip = target.closest(".coin-filters, .ticker")!
    const edge = clip.getBoundingClientRect()
    return {
      reach,
      visible: target.matches(":focus-visible"),
      // Pixels cut off on the left, top, right and bottom.
      cut: [
        box.left - reach - edge.left,
        box.top - reach - edge.top,
        edge.right - box.right - reach,
        edge.bottom - box.bottom - reach,
      ].map((room) => Math.min(0, Math.round(room)) || 0),
      mask: getComputedStyle(clip).maskImage,
    }
  })
const wholeRing = { reach: 7, visible: true, cut: [0, 0, 0, 0], mask: "none" }

for (const [width, reducedMotion] of [
  [1440, "no-preference"],
  [390, "no-preference"],
  [390, "reduce"],
] as const)
  test(`the focus ring of every chip and recent pull is whole at ${width}px, motion ${reducedMotion}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion })
    await page.setViewportSize({ width, height: 900 })
    await page.route("**/api/v3/events?**", async (route) => {
      const now = Math.floor(Date.now() / 1000)
      const items = [62, 15, 10, 79, 29].map((serial, i) => ({
        kind: "settle",
        ok: true,
        serials: [serial],
        signature: "ring-" + serial,
        blockTime: now - 600 * (i + 1),
      }))
      await route.fulfill({ json: { items, pages: 1 } })
    })
    await page.goto("/?lang=en")
    const cards = page.locator("#m-recent > li:not([aria-hidden]) button")
    const running = reducedMotion === "no-preference"
    await expect(page.locator(".ticker")).toHaveAttribute("data-mode", running ? "run" : "still")
    // Let the first card run partly past the left edge, where the browser cannot scroll to it.
    if (running)
      await expect
        .poll(
          () =>
            cards
              .first()
              .evaluate(
                (card) =>
                  card.getBoundingClientRect().left -
                  card.closest(".ticker")!.getBoundingClientRect().left,
              ),
          { intervals: [100] },
        )
        .toBeLessThan(-30)
    // From a keyboard focus, focus moved by script shows its ring too.
    await page.keyboard.press("Tab")
    for (let i = 0; i < (await cards.count()); i++) {
      await cards.nth(i).focus()
      await page.waitForTimeout(100)
      expect(await ringRoom(page), `recent pull ${i}`).toEqual(wholeRing)
    }
    const chips = page.locator(".coin-filters .chip")
    for (let i = 0; i < (await chips.count()); i++) {
      await chips.nth(i).focus()
      expect(await ringRoom(page), `chip ${i}`).toEqual(wholeRing)
    }
  })

test("a long balance wraps inside Add SOL on a phone", async ({ page }) => {
  await page.goto("/?lang=en")
  await page.evaluate(() => document.fonts.ready)
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 844 })
    const overflow = await page.evaluate(() => {
      const dialog = document.createElement("dialog")
      dialog.className = "sheet framed-sheet"
      dialog.innerHTML = `<div class="sheet-heading"><h2>Add SOL</h2></div>
        <div class="sheet-body"><p class="deposit-balance"><b>1,234.123456789 SOL</b></p></div>`
      document.body.append(dialog)
      dialog.showModal()
      const body = dialog.querySelector(".sheet-body")!
      const result = body.scrollWidth - body.clientWidth
      dialog.remove()
      return result
    })
    expect(overflow, `at ${width}px`).toBe(0)
  }
})

test("a long balance keeps one line inside Add SOL on a phone", async ({ page }) => {
  await page.goto("/?lang=en")
  await page.evaluate(() => document.fonts.ready)
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 844 })
    const balance = await page.evaluate(() => {
      const dialog = document.createElement("dialog")
      dialog.className = "sheet framed-sheet"
      dialog.innerHTML = `<div class="sheet-heading"><h2>Add SOL</h2></div>
        <div class="sheet-body"><p class="deposit-balance"><b style="--characters:19">1,234.123456789 SOL</b></p></div>`
      document.body.append(dialog)
      dialog.showModal()
      const body = dialog.querySelector(".sheet-body")!
      const result = {
        overflow: body.scrollWidth - body.clientWidth,
        height: dialog.querySelector(".deposit-balance")!.getBoundingClientRect().height,
      }
      dialog.remove()
      return result
    })
    expect(balance, `at ${width}px`).toEqual({ overflow: 0, height: 52 })
  }
})

for (const lang of ["en", "ja", "zh-CN", "ko"])
  test(`the price change keeps its sign, amount and period apart (${lang})`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`/?coin=79&lang=${lang}`)
    const change = page.getByRole("figure").locator(".price-change")
    await expect(change).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    const gaps = await change.evaluate((node) => {
      const box = (target: Node) => {
        const range = document.createRange()
        range.selectNodeContents(target)
        return range.getBoundingClientRect()
      }
      const [sign] = node.querySelectorAll("[aria-hidden]")
      const amount = box(node.lastChild!)
      const period = box(node.parentElement!.lastChild!)
      const ranges = node.closest("figcaption")!.querySelector(".chart-ranges")!
      const buttons = ranges.getBoundingClientRect()
      return {
        sign: sign && amount.left - sign.getBoundingClientRect().right,
        period: period.left - amount.right,
        // Below the price on a second line, the period has the row to itself.
        buttons: period.bottom <= buttons.top ? 8 : buttons.left - period.right,
      }
    })
    expect(gaps.sign, "between the sign and the amount").toBeCloseTo(4, 0)
    expect(gaps.period, "between the amount and the period").toBeCloseTo(8, 0)
    expect(gaps.buttons, "between the period and the range buttons").toBeGreaterThanOrEqual(8)
  })

for (const lang of ["en", "ja", "zh-CN", "ko"])
  test(`Draw now on a coin page stays above the tab bar on a short phone (${lang})`, async ({
    page,
  }) => {
    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 664 })
      await page.goto(`/coins/51?lang=${lang}`)
      await page.evaluate(() => document.fonts.ready)
      const draw = page.locator("#coin-page a[data-free-draw]")
      await expect(draw).toBeVisible()
      expect(
        await draw.evaluate((link) => {
          const { left, top, width, height, bottom } = link.getBoundingClientRect()
          const bar = document.querySelector("#main-navigation")!.getBoundingClientRect()
          return {
            pressable: link.contains(document.elementFromPoint(left + width / 2, top + height / 2)),
            aboveBar: bottom < bar.top,
          }
        }),
        `at ${width}×664`,
      ).toEqual({ pressable: true, aboveBar: true })
    }
  })

const pool = "EUr22n9XtnfKPqJoZCQNj4W1fLQ3TEY5QHpWQ3t9svsr"
const pooledCoin = {
  pool,
  asset: {
    serial: 71,
    id: "h5XhTFoJ62YLAJXJfB8JguAnwB1Lx7cD1chkwFPCAu7",
    minted: true,
    inEscrow: true,
    owner: pool,
    collection: pool,
    uri: "/inventory/v3/71.json",
  },
  index: { indexedAt: 1797011437046, backlog: 0, historyError: null },
  history: [],
}

// Also runs in mobile WebKit (check.yml).
for (const lang of ["en", "ja", "zh-CN", "ko"])
  test(`coin values in one row start level when one of them wraps (${lang})`, async ({ page }) => {
    await page.route("**/api/v3/assets/71", (route) => route.fulfill({ json: pooledCoin }))
    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 844 })
      await page.goto(`/coins/71?lang=${lang}`)
      await page.evaluate(() => document.fonts.ready)
      const panel = page.getByRole("tabpanel")
      for (const [index, tab] of ["Details", "Proof"].entries()) {
        await page.getByRole("tab").nth(index).click()
        if (tab === "Proof") await expect(panel.getByText("h5Xh…CAu7")).toBeVisible()
        const values = await panel.locator(".tile").evaluateAll((tiles) => {
          // Which real values wrap depends on the installed fonts, so lengthen the left value of the first row and the
          // right value of the second until they wrap in any font.
          for (const i of [0, 3]) {
            const value = tiles[i]!.querySelector("dd")!
            value.textContent = `${value.textContent} `.repeat(20)
          }
          return tiles.map((tile) => {
            const value = tile.querySelector("dd")!
            const { top } = value.getBoundingClientRect()
            // The text itself, because the value's box can be stretched.
            const text = document.createRange()
            text.selectNodeContents(value)
            return {
              row: tile.getBoundingClientRect().top,
              top,
              gap: top - tile.querySelector("dt")!.getBoundingClientRect().bottom,
              textHeight: text.getBoundingClientRect().height,
            }
          })
        })
        const at = `${tab} at ${width}px`
        for (let i = 0; i + 1 < values.length; i += 2) {
          const [left, right] = [values[i]!, values[i + 1]!]
          expect(right.row, `${at}: tiles ${i} and ${i + 1} share a row`).toBe(left.row)
          if (i < 4)
            expect(
              Math.abs(left.textHeight - right.textHeight),
              `${at}: value ${i} or ${i + 1} takes more lines than the other`,
            ).toBeGreaterThanOrEqual(20)
          expect
            .soft(right.top, `${at}: values ${i} and ${i + 1} start level`)
            .toBeCloseTo(left.top, 1)
        }
        // 2px between the boxes, which shows as 3px between the letters.
        for (const [i, value] of values.entries())
          expect.soft(value.gap, `${at}: value ${i} follows its label`).toBeCloseTo(2, 1)
      }
    }
  })

// Also runs in mobile WebKit (check.yml), which has no word-break: auto-phrase.
test("Japanese headings wrap between phrases", async ({ page }) => {
  const headings = () =>
    page.locator("h1:visible, h2:visible").evaluateAll((nodes) =>
      nodes
        .filter((node) => /[ぁ-んァ-ヶ一-龠]/.test(node.textContent ?? ""))
        .map((node) => {
          const lines: string[] = []
          let top: number | undefined
          const texts = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
          for (let text = texts.nextNode(); text; text = texts.nextNode())
            for (let i = 0; i < text.textContent!.length; i++) {
              const range = document.createRange()
              range.setStart(text, i)
              range.setEnd(text, i + 1)
              const box = range.getBoundingClientRect()
              if (!box.width) continue
              if (top === undefined || box.top > top + box.height / 2) {
                lines.push("")
                top = box.top
              }
              lines[lines.length - 1] += range.toString()
            }
          return lines.map((line) => line.trim())
        }),
    )
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 844 })
    for (const path of ["/", "/market", "/profile", "/trade-demo"]) {
      await page.goto(`${path}?lang=ja`)
      await expect(page.locator("h1").first()).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      for (const heading of await headings())
        expect(heading, `${path} at ${width}px`).toHaveLength(1)
    }
  }
})

for (const width of [1440, 390])
  test(`the header gains its surface on scroll without moving anything at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 700 })
    await page.goto("/?lang=en")
    await page.evaluate(() => document.fonts.ready)
    const surface = () =>
      page.evaluate(
        () => getComputedStyle(document.querySelector(".site-header")!, "::before").opacity,
      )
    const boxes = () =>
      page.evaluate(() =>
        [".site-header", ".brand", "#main-navigation", ".menu-trigger", "main"].map((selector) => {
          const { x, y, width, height } = document.querySelector(selector)!.getBoundingClientRect()
          const scrolled = selector === "main" ? scrollY : 0
          return [selector, ...[x, y + scrolled, width, height].map((value) => Math.round(value))]
        }),
      )
    const top = await boxes()
    expect(await surface(), "clear at the top of the page").toBe("0")
    await page.evaluate(() => scrollTo(0, 300))
    await expect.poll(surface).toBe("1")
    // On a phone this includes the tab bar, which a backdrop-filter on the header itself would pull up into it.
    expect(await boxes()).toEqual(top)
    await page.evaluate(() => scrollTo(0, 0))
    await expect.poll(surface).toBe("0")
  })

test("a jump while the header surface fades in brings it at once, and plain scrolling keeps the fade", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 700 })
  await page.goto("/market?lang=en")
  await expect(page.locator("#market-sort-filter")).toBeEnabled()
  const root = page.locator("html")
  const jump = await page.evaluate(async () => {
    const frame = () => new Promise(requestAnimationFrame)
    const surface = () =>
      Number(getComputedStyle(document.querySelector(".site-header")!, "::before").opacity)
    scrollTo(0, 40)
    await frame()
    await frame()
    const fading = surface()
    scrollTo(0, 300)
    await frame()
    return { fading, landed: surface() }
  })
  expect(jump.fading, "the jump comes while the surface fades in").toBeLessThan(1)
  expect(jump.landed, "the surface in the first frame after the jump").toBe(1)

  await page.evaluate(() => scrollTo(0, 0))
  await expect(root).not.toHaveAttribute("data-scrolled")
  await expect
    .poll(() =>
      page.evaluate(
        () => getComputedStyle(document.querySelector(".site-header")!, "::before").opacity,
      ),
    )
    .toBe("0")
  // Small steps, one a frame, until the surface is whole.
  const fade = await page.evaluate(async () => {
    const frame = () => new Promise(requestAnimationFrame)
    const header = document.querySelector<HTMLElement>(".site-header")!
    let ended = 0
    header.addEventListener("transitionend", (event) => {
      if (event.pseudoElement === "::before") ended = event.elapsedTime
    })
    while (!ended && scrollY < 2000) {
      scrollBy(0, 8)
      await frame()
    }
    return ended
  })
  expect(fade, "seconds the surface takes while a visitor scrolls").toBeCloseTo(0.45)
  await expect(root).toHaveAttribute("data-scrolled", "")
})

test("Back to a scrolled page never shows its text through a clear header", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 })
  // The least the surface showed while the page was scrolled: in every frame, and before the page itself hears of
  // its position, because a restored one is painted a frame before the page's events.
  await page.addInitScript(() => {
    const state = Object.assign(window, { leastSurface: null as number | null })
    const sample = () => {
      const header = document.querySelector(".site-header")
      if (!header || scrollY <= 30) return
      const shown = Number(getComputedStyle(header, "::before").opacity)
      state.leastSurface = Math.min(state.leastSurface ?? 1, shown)
    }
    const frame = () => {
      sample()
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
    addEventListener("scroll", sample, { passive: true })
    addEventListener("pageshow", sample)
  })
  await page.goto("/market?lang=en")
  await page.evaluate(() => scrollTo(0, 600))
  await expect(page.locator("html")).toHaveAttribute("data-scrolled")
  await page.evaluate(() => Object.assign(window, { leastSurface: null }))
  await page.goto("/profile?lang=en")
  // The surface may not wait for the page's modules.
  await page.route(/\.js(?:\?|$)/, (route) => route.abort())
  await page.goBack()
  const least = () =>
    page.evaluate(() => (window as unknown as { leastSurface: number | null }).leastSurface)
  await expect.poll(least).not.toBeNull()
  expect(await least()).toBe(1)
})

test("Back inside the app to a page scrolled only a little brings its header surface at once", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 700 })
  await page.goto("/market?lang=en")
  await expect(page.locator("#market-sort-filter")).toBeEnabled()
  await page.evaluate(() => Object.assign(window, { sameDocument: true }))
  await page.evaluate(() => scrollTo(0, 50))
  await expect(page.locator("html")).toHaveAttribute("data-scrolled")
  await page.locator('#main-navigation a[data-locale-path="/profile"]').click()
  await expect(page).toHaveURL(/\/profile/)
  const surface = () =>
    page.evaluate(() =>
      Number(getComputedStyle(document.querySelector(".site-header")!, "::before").opacity),
    )
  await expect.poll(surface).toBe(0)
  const least = page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        let shown = 1
        let until = Infinity
        const frame = () => {
          if (scrollY > 30) {
            until = Math.min(until, performance.now() + 300)
            const header = document.querySelector(".site-header")!
            shown = Math.min(shown, Number(getComputedStyle(header, "::before").opacity))
          }
          if (performance.now() < until) requestAnimationFrame(frame)
          else resolve(shown)
        }
        requestAnimationFrame(frame)
      }),
  )
  await page.evaluate(() => history.back())
  expect(await least).toBe(1)
  expect(await page.evaluate(() => "sameDocument" in window)).toBe(true)
})
