// The purchase screens of the read-only pull request preview: sample data, a simulated wallet, no chain.
import { expect, test, type Browser, type Page } from "@playwright/test"

import {
  checks,
  refusals,
  sampleCost,
  scenarios,
  type ScenarioName,
} from "../scripts/pr-preview/purchase-scenarios"
import { drawPrice } from "../src/gacha/draw-price"
import { aboutSol, sol, solAmount } from "../src/gacha/purchase-view"

const origin = process.env.PR_PREVIEW_URL
test.skip(!origin, "Requires a server built with --mode pr-preview")

const languages = ["en", "ja", "zh-CN", "ko"] as const
const viewports = [
  { width: 1440, height: 1000 },
  { width: 390, height: 844 },
  { width: 360, height: 800 },
]
/** A phone's scrollbar takes no width. A desktop browser's can, so a narrow desktop window is not a phone. */
async function onEveryScreen(
  browser: Browser,
  check: (page: Page, viewport: (typeof viewports)[number]) => Promise<void>,
) {
  for (const viewport of viewports) {
    const phone = viewport.width < 1024
    const context = await browser.newContext({ viewport, isMobile: phone, hasTouch: phone })
    await check(await context.newPage(), viewport)
    await context.close()
  }
}

async function open(page: Page, params: Record<string, string>, path = "/") {
  await page.goto(`${origin}${path}?${new URLSearchParams({ lang: "en", ...params })}`)
  if (path === "/") await expect(page.locator("#m-action")).toHaveAttribute("data-signatures", "0")
  await page.evaluate(() => document.fonts.ready)
}
const send = (page: Page, detail: object) =>
  page.evaluate(
    (detail) => document.dispatchEvent(new CustomEvent("purchase-preview", { detail })),
    detail,
  )
const panel = (page: Page) => {
  const action = page.locator("#m-action")
  return {
    action,
    button: action.locator("button"),
    description: action.locator(".status"),
    announcement: action.getByRole("status"),
    wallet: page.getByRole("dialog", { name: "Simulated wallet approval" }),
    signatures: () => action.getAttribute("data-signatures"),
  }
}

/** The states that point to the buyer's transaction. Before the signature there is none. */
const withLink = new Set<ScenarioName>([
  "confirming",
  "drawing",
  "result-unknown",
  "checking-result",
  "refunding",
  "refunded",
])

/** Shows each state in turn and measures the panel, its text and the fixed bar in the same page. */
const measure = (page: Page, names: ScenarioName[]) =>
  page.evaluate(async (names) => {
    const machine = document.querySelector(".machine")!
    const bar = document.getElementById("draw-bar")!
    // The bar only shows once the panel has left the screen.
    if (innerWidth < 1024)
      while (bar.hidden) {
        scrollTo(0, document.body.scrollHeight)
        await new Promise(requestAnimationFrame)
      }
    const box = (element: Element) => {
      const { x, y, width, height } = element.getBoundingClientRect()
      const from = machine.getBoundingClientRect()
      return [x - from.x, y - from.y, width, height].map((n) => Math.round(n * 10) / 10)
    }
    const text = (element: Element) => {
      const range = document.createRange()
      range.selectNodeContents(element)
      return range.getBoundingClientRect()
    }
    /** How far the label and its mark stay from the button's padding. Negative is too wide. */
    const room = (button: Element) => {
      const { left, right, height } = button.getBoundingClientRect()
      const { paddingLeft, paddingRight } = getComputedStyle(button)
      const label = text(button)
      const mark = getComputedStyle(button, "::before").content === '""' ? 16 + 8 : 0
      return {
        left: Math.round(label.left - mark - left - parseFloat(paddingLeft)),
        right: Math.round(right - parseFloat(paddingRight) - label.right),
        lines: Math.round(label.height / (height / 3)),
      }
    }
    const [button, status] = machine.querySelectorAll("#m-action > button, #m-action > .status")
    const barButton = bar.querySelector("button")!
    const states = []
    for (const scenario of names) {
      document.dispatchEvent(new CustomEvent("purchase-preview", { detail: { scenario } }))
      await new Promise((resolve) => setTimeout(resolve))
      const phone = innerWidth < 1024
      states.push({
        scenario,
        size: {
          panel: box(machine)[3],
          button: box(button!),
          status: box(status!),
          bar: phone && [bar.offsetHeight, barButton.offsetHeight, barButton.offsetWidth],
        },
        lines: Math.round(text(status!).height / 20),
        rooms: [room(button!), ...(phone ? [room(barButton)] : [])],
        same: !phone || button!.textContent === barButton.textContent,
        overflow: document.documentElement.scrollWidth - innerWidth,
        text: status!.textContent!,
        links: status!.querySelectorAll("a").length,
        warnings: machine.querySelectorAll(".notice, [role=alert]").length,
      })
    }
    return states
  }, names)

for (const lang of languages)
  test(`every state keeps one size and its whole text (${lang})`, async ({ browser }) => {
    await onEveryScreen(browser, async (page, viewport) => {
      const at = `${lang} ${viewport.width}px`
      await open(page, { purchase: "ready", lang })
      const states = await measure(page, Object.keys(scenarios) as ScenarioName[])
      expect(states[0]!.size.button[3]).toBe(56)
      expect(states[0]!.size.status[3]).toBe(40)
      if (viewport.width < 1024) expect(states[0]!.size.bar).toEqual([72, 48, expect.any(Number)])
      for (const state of states) {
        const name = `${state.scenario} ${at}`
        expect.soft(state.size, name).toEqual(states[0]!.size)
        expect.soft(state.lines, name).toBeLessThanOrEqual(2)
        for (const room of state.rooms) {
          expect.soft(Math.min(room.left, room.right), name).toBeGreaterThanOrEqual(0)
          expect.soft(room.lines, name).toBe(1)
        }
        expect.soft(state.same, `${name}: the bar says what the panel says`).toBe(true)
        expect.soft(state.overflow, name).toBeLessThanOrEqual(0)
        expect.soft(state.warnings, name).toBe(0)
        expect.soft(state.links, name).toBe(withLink.has(state.scenario) ? 1 : 0)
        expect.soft(state.text, name).not.toMatch(/\d\s*(?:s\b|sec|min|秒|分|초)/)
      }
    })
  })

for (const lang of languages)
  test(`an amount of any length fits its place (${lang})`, async ({ browser }) => {
    await onEveryScreen(browser, async (page, viewport) => {
      for (const lamports of [drawPrice()!, 1_234_567_890]) {
        const at = `${lamports} ${lang} ${viewport.width}px`
        await open(page, { purchase: "ready", paid: String(lamports), lang })
        // The price is one setting, so another one is put into the page the way the server would write it.
        await page.locator("#m-price").evaluate((price, amount) => {
          price.querySelector("b")!.textContent = amount
          price.style.setProperty("--characters", String(amount.length))
        }, solAmount(lamports))
        const states = await measure(page, ["ready", "refunding", "refunded"])
        for (const { scenario, lines, size } of states) {
          expect.soft(lines, `${scenario} ${at}`).toBeLessThanOrEqual(2)
          expect.soft(size, `${scenario} ${at}`).toEqual(states[0]!.size)
        }
        const outside = await page.locator("#m-price").evaluate((price) => {
          const cell = price.parentElement!.getBoundingClientRect()
          const number = price.querySelector("b")!.getBoundingClientRect()
          const beside = document.getElementById("m-ev")!.getBoundingClientRect()
          return { right: number.right - cell.right, bottom: number.bottom - beside.bottom }
        })
        expect.soft(outside.right, `price ${at}`).toBeLessThanOrEqual(0)
        expect.soft(Math.abs(outside.bottom), `the numbers' line ${at}`).toBeLessThan(0.5)
      }
    })
  })

test("the price and a refund show what they are given, never a fixed amount", async ({ page }) => {
  await open(page, { purchase: "refunded", paid: "1234567890" })
  const { action, description } = panel(page)
  await expect(page.locator("#m-price")).toHaveText(sol(drawPrice()!))
  await expect(description).toContainText("1.23456789 SOL was returned to your wallet.")
  await send(page, { scenario: "refunding" })
  await expect(description).toContainText("Returning 1.23456789 SOL to you.")
  await expect(action.locator(".network-cost dd")).toHaveText(aboutSol(sampleCost()))
  await send(page, { scenario: "cost-unreadable" })
  await expect(action.locator(".network-cost dd")).toHaveText("—")
})

test("a sold-out pool shows nothing left, and the count comes back with the pool", async ({
  page,
}) => {
  await open(page, { purchase: "sold-out" })
  await expect(page.locator("#m-left")).toHaveText("0/100")
  await expect(page.locator("#m-ev")).toHaveText("—")
  await send(page, { scenario: "ready" })
  await expect(page.locator("#m-left")).not.toHaveText("0/100")
  await expect(page.locator("#m-ev")).not.toHaveText("—")
})

test("no press opens the wallet while the buyer cannot draw", async ({ page }) => {
  await open(page, { purchase: "ready" })
  const { button, wallet, signatures } = panel(page)
  for (const name of Object.keys(scenarios) as ScenarioName[]) {
    await send(page, { scenario: name })
    if ((await button.getAttribute("data-look")) === "draw") continue
    // aria-disabled keeps the button focusable, so the press is real.
    await button.click({ force: true })
    await page.waitForTimeout(100)
    expect(await signatures(), name).toBe("0")
    await expect(wallet, name).toHaveCount(0)
  }
  for (const [move, label] of [
    [{ pool: "busy" }, "Someone is drawing"],
    [{ intake: "paused" }, "Not open now"],
  ] as const) {
    await send(page, { scenario: "ready", move })
    await button.click()
    await expect(button).toHaveText(label)
    expect(await signatures()).toBe("0")
  }
})

test("the draw comes back by itself, without a reload or the wallet", async ({ page }) => {
  await open(page, { purchase: "ready" })
  const { button, wallet, signatures } = panel(page)
  for (const name of ["busy", "refused-busy", "not-open", "paused"] as const) {
    await send(page, { scenario: name })
    await expect(button).toHaveAttribute("data-look", "blocked")
    await send(page, { move: { pool: "open", intake: "open" } })
    await expect(button, name).toHaveText("Draw now")
    await expect(wallet).toHaveCount(0)
    expect(await signatures()).toBe("0")
  }
})

for (const [refused, label] of [
  ["busy", "Someone is drawing"],
  ["ready", "Draw now"],
  ["sold-out", "All coins drawn"],
  ["not-open", "Not open now"],
  ["unreadable", "Check again"],
] satisfies [keyof typeof refusals, string][])
  test(`a refused purchase shows the pool as it is now: ${refused}`, async ({ page }) => {
    await open(page, { purchase: "ready", refused })
    const { button, description, wallet, signatures } = panel(page)
    await button.click()
    await wallet.getByRole("button", { name: "Approve once" }).click()
    await expect(description).toContainText(
      refused === "ready" ? "No payment was made earlier." : "You weren’t charged for the draw",
    )
    await expect(button).toHaveText(label)
    expect(await signatures()).toBe("1")
  })

test("two refusals in a row wait for the buyer", async ({ page }) => {
  await open(page, { purchase: "ready", refused: "twice" })
  const { button, wallet, signatures } = panel(page)
  await button.click()
  await wallet.getByRole("button", { name: "Approve once" }).click()
  await expect(button).toHaveText("Draw now")
  await button.click()
  await wallet.getByRole("button", { name: "Approve once" }).click()
  await expect(button).toHaveText("Check again")
  await button.click()
  await expect(button).toHaveText("Draw now")
  expect(await signatures()).toBe("2")
  await expect(wallet).toHaveCount(0)
})

test("without a quote the wallet stays closed until the buyer checks and draws again", async ({
  page,
}) => {
  await open(page, { purchase: "ready", ending: "unprepared" })
  const { button, wallet, signatures } = panel(page)
  await button.click()
  await expect(button).toHaveText("Checking…")
  await expect(button).toHaveText("Check again")
  // Longer than one background read, which must not bring the draw back.
  await page.waitForTimeout(6_000)
  await expect(button).toHaveText("Check again")
  await button.click()
  await expect(button).toHaveText("Draw now")
  await expect(wallet).toHaveCount(0)
  expect(await signatures()).toBe("0")
})

test("checking an unknown result again makes no new purchase", async ({ page }) => {
  await open(page, { purchase: "ready", ending: "unknown" })
  const { action, button, description, wallet, signatures } = panel(page)
  await button.click()
  await wallet.getByRole("button", { name: "Approve once" }).click()
  await expect(button).toHaveText("Check again")
  await expect(description).toContainText("Checking again won’t charge you.")
  const purchase = await action.getAttribute("data-purchase")
  const link = await description.getByRole("link").getAttribute("href")
  await button.click()
  await expect(button).toHaveText("Check again")
  expect(await signatures()).toBe("1")
  expect(await action.getAttribute("data-purchase")).toBe(purchase)
  expect(await description.getByRole("link").getAttribute("href")).toBe(link)
  await expect(description).not.toContainText(/received|returned|No payment/i)
})

test("focus stays on the button, and each change after a press is read out once", async ({
  page,
}) => {
  await open(page, { purchase: "ready" })
  const { action, button, wallet, announcement } = panel(page)
  await announcement.evaluate((element) => {
    const heard: string[] = []
    Object.assign(window, { heard })
    new MutationObserver(() => heard.push(element.textContent!)).observe(element, {
      childList: true,
      characterData: true,
      subtree: true,
    })
  })
  const heard = () => page.evaluate(() => (window as unknown as { heard: string[] }).heard)
  // Other people's draws are silent.
  await send(page, { move: { pool: "busy" } })
  await expect(button).toHaveText("Someone is drawing")
  await send(page, { move: { pool: "open" } })
  await expect(button).toHaveText("Draw now")
  expect(await heard()).toEqual([])

  await button.focus()
  const first = await button.elementHandle()
  await page.keyboard.press("Enter")
  await wallet.getByRole("button", { name: "Approve once" }).click()
  await expect(button).toBeFocused()
  await expect(button).toHaveText("Drawing your coin…")
  await expect(button).toBeFocused()
  expect(await first!.evaluate((element) => element.isConnected)).toBe(true)
  expect(await heard()).toEqual([
    "Checking…",
    "Confirm in your wallet…",
    "Checking purchase… Waiting for purchase confirmation.",
    "Drawing your coin… Purchase confirmed. Waiting for the result.",
  ])
  const describedBy = await button.getAttribute("aria-describedby")
  await expect(action.locator(`#${describedBy}`)).toContainText("Purchase confirmed.")
})

test("a delivered purchase opens to its result, and Draw again starts from the panel", async ({
  page,
}) => {
  await open(page, { purchase: "ready" })
  const { button, wallet, signatures } = panel(page)
  await button.click()
  await wallet.getByRole("button", { name: "Approve once" }).click()
  await page
    .getByRole("dialog", { name: "Open your pack" })
    .getByRole("button", { name: "Open", exact: true })
    .click()
  const result = page.getByRole("dialog", { name: "Theron Owl" })
  await result.getByText("Proof", { exact: true }).click()
  await expect(result.locator(".draw-checks")).toContainText("Block value matches")
  await result.getByRole("button", { name: "Draw again" }).click()
  await expect(result).toHaveCount(0)
  await expect(wallet).toBeVisible()
  expect(await signatures()).toBe("2")
})

test("a coin that arrives while another sheet is open covers it and gives it back", async ({
  page,
}) => {
  await open(page, { purchase: "ready", wait: "7" })
  const { button, wallet } = panel(page)
  await button.click()
  await wallet.getByRole("button", { name: "Approve once" }).click()
  await expect(button).toHaveText("Drawing your coin…")
  const pull = page.locator("#m-recent > li:not([aria-hidden]) button").first()
  const name = await pull.locator(".pull-text b").textContent()
  await pull.focus()
  await page.keyboard.press("Enter")
  const coin = page.locator("dialog[open]:has(.coin-view)")
  const proof = coin.getByRole("tab", { name: "Proof" })
  await proof.click()
  const pack = page.getByRole("dialog", { name: "Open your pack" })
  await expect(pack.getByRole("button", { name: "Open", exact: true })).toBeVisible()
  // In front, with the buyer's sheet still open behind it.
  await expect(pack).toBeFocused()
  expect(
    await pack.evaluate((dialog) =>
      dialog.contains(document.elementFromPoint(innerWidth / 2, innerHeight / 2)),
    ),
  ).toBe(true)
  await expect(coin).toHaveCount(1)
  await pack.getByRole("button", { name: "Skip" }).click()
  const result = page.locator("dialog[open]:has(.result-card)")
  await expect(result.getByRole("heading")).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(result).toHaveCount(0)
  await expect(proof).toBeFocused()
  await expect(proof).toHaveAttribute("aria-selected", "true")
  await page.keyboard.press("Escape")
  await expect(coin).toHaveCount(0)
  // The ticker moved on under the sheet, so another card of the same pull may take the focus.
  await expect(page.locator(":focus .pull-text b")).toHaveText(name!)
})

for (const [balance, opens] of [
  ["enough", false],
  ["short", true],
  ["empty", true],
  ["unreadable", false],
] as const)
  test(`a wallet with ${balance} SOL ${opens ? "is asked to add some" : "goes on to the wallet"}`, async ({
    page,
  }) => {
    await open(page, { purchase: "ready", balance })
    const { button, wallet, signatures } = panel(page)
    const sheet = page.getByRole("dialog", { name: "Add SOL" })
    await button.click()
    await expect(opens ? sheet : wallet).toBeVisible()
    await expect(opens ? wallet : sheet).toHaveCount(0)
    expect(await signatures()).toBe(opens ? "0" : "1")
    if (!opens) return
    await expect(sheet).toContainText("0.0035 SOL to draw")
    await expect(sheet).not.toContainText("Ready to draw")
    await expect(button).toHaveText("Draw now")
    for (const width of [360, 390, 1440]) {
      await page.setViewportSize({ width, height: 844 })
      const line = await sheet.locator(".deposit-balance").evaluate((p) => ({
        height: p.getBoundingClientRect().height,
        fits: p.firstElementChild!.getBoundingClientRect().width <= p.clientWidth,
      }))
      expect(line, `the balance at ${width}px`).toEqual({ height: 52, fits: true })
    }
    await page.keyboard.press("Escape")
    await expect(button).toBeFocused()
  })

test("more SOL is not asked for while the buyer cannot draw", async ({ page }) => {
  await open(page, { purchase: "ready", balance: "empty" })
  const { button } = panel(page)
  for (const [move, label] of [
    [{ pool: "busy" }, "Someone is drawing"],
    [{ pool: "soldOut" }, "All coins drawn"],
    [{ intake: "paused" }, "Not open now"],
    [{ pool: "unreadable" }, "Check again"],
  ] as const) {
    await send(page, { scenario: "ready", move })
    await expect(button).toHaveText("Draw now")
    await button.click()
    await expect(button).toHaveText(label)
    await expect(page.getByRole("dialog", { name: "Add SOL" })).toHaveCount(0)
  }
})

test("a refund returns what the purchase paid and shows no result", async ({ page }) => {
  // The page offers one price; the purchase paid another, and the refund says that one.
  await open(page, { purchase: "ready", ending: "refunded", paid: "1234567890" })
  await expect(page.locator("#m-price")).toHaveText(sol(drawPrice()!))
  const { button, description, wallet } = panel(page)
  await button.click()
  await wallet.getByRole("button", { name: "Approve once" }).click()
  await expect(button).toHaveText("Refunding…")
  await expect(description).toContainText("Returning 1.23456789 SOL to you.")
  await expect(description).toContainText("1.23456789 SOL was returned to your wallet.")
  await expect(button).toHaveText("Draw now")
  await expect(page.locator(".result-card, .draw-checks")).toHaveCount(0)
})

const resultSheet = (page: Page) =>
  page.locator("dialog[open]").filter({ has: page.locator(".result-card") })

test.describe("the block check in the proof", () => {
  test("says which of the three answers it is in words alone", async ({ page }) => {
    const words = new Set<string>()
    for (const check of ["matched", "unchecked", "mismatched"] as const) {
      await open(page, { purchase: "", check })
      const sheet = resultSheet(page)
      await expect(sheet).toBeVisible()
      const proof = sheet.locator("details.proof")
      await expect(proof).toHaveJSProperty("open", check === "mismatched")
      if (check !== "mismatched") await proof.locator("summary").click()
      const rows = await sheet.locator(".draw-checks li").allTextContents()
      expect(rows).toHaveLength(3)
      words.add(rows.map((row) => row.replace(/^[✓✗–]/, "")).join("\n"))
      await expect(sheet.locator(".draw-checks")).toContainText("Received by your wallet US51…ELFx")
      const warnings = check === "mismatched" ? 1 : 0
      await expect(sheet.locator(".notice")).toHaveCount(warnings)
      await expect(sheet.locator(".draw-checks .bad")).toHaveCount(warnings)
      await expect(sheet.getByText("Draw calculation verified")).toHaveCount(1 - warnings)
      await expect(sheet.getByText("Provider value")).toHaveCount(warnings)
      await expect(sheet.getByRole("button", { name: "Draw again" })).toHaveCount(1 - warnings)
      await expect(sheet.locator(".facts a")).toHaveCount(1)
      await expect(sheet.locator(".proof-limits")).toContainText("the proof can’t rule this out")
    }
    expect(words.size).toBe(3)
  })

  test("a mismatch is on the first screen, and its contact can be reached by keyboard", async ({
    page,
  }) => {
    for (const viewport of viewports) {
      await page.setViewportSize(viewport)
      await open(page, { check: "mismatched" })
      const notice = resultSheet(page).locator(".notice.error")
      await expect(notice).toBeInViewport({ ratio: 1 })
      const contact = notice.getByRole("link")
      await expect(contact).toHaveText("Contact support@luster.finance")
      await expect(contact).toHaveAttribute("href", "mailto:support@luster.finance")
      await expect(notice.getByRole("alert")).toHaveText(
        "Block value doesn’t match. This result can’t be confirmed.",
      )
      expect((await contact.boundingBox())!.height).toBe(44)
      const edges = await notice.evaluate((element) => {
        const left = (node: Node) => {
          const range = document.createRange()
          range.selectNodeContents(node)
          return Math.round(range.getBoundingClientRect().left)
        }
        return {
          width: element.getBoundingClientRect().width,
          card: element.closest(".result-card")!.getBoundingClientRect().width,
          sentence: left(element.querySelector("[role=alert]")!),
          contact: left(element.querySelector("a")!),
        }
      })
      expect(edges.width).toBe(edges.card)
      expect(edges.contact).toBe(edges.sentence)
      while (!(await contact.evaluate((link) => link === document.activeElement)))
        await page.keyboard.press("Tab")
      const ring = await contact.evaluate((link) => {
        const { outlineOffset, outlineStyle } = getComputedStyle(link)
        const [inner, outer] = [link, link.parentElement!].map((e) => e.getBoundingClientRect())
        return { outlineOffset, outlineStyle, inside: inner!.left >= outer!.left }
      })
      expect(ring).toEqual({ outlineOffset: "-2px", outlineStyle: "solid", inside: true })
    }
  })

  test("a late mismatch keeps focus, and moves it only off the button it removes", async ({
    page,
  }) => {
    for (const focused of ["Close", "Draw again"]) {
      await open(page, { check: "checking" })
      const sheet = resultSheet(page)
      await expect(sheet.locator(".draw-checks .sk")).toHaveCount(1)
      await expect(sheet.locator(".draw-checks")).not.toContainText("not checked")
      await sheet.getByRole("button", { name: focused }).focus()
      await send(page, { check: "mismatched" })
      await expect(sheet.getByRole("alert")).toHaveCount(1)
      await expect(
        focused === "Close"
          ? sheet.getByRole("button", { name: "Close" })
          : sheet.getByRole("link", { name: "Your coins" }),
      ).toBeFocused()
    }
  })

  for (const lang of languages)
    test(`nothing below a late answer moves on any screen (${lang})`, async ({ browser }) => {
      await onEveryScreen(browser, async (page, { width }) => {
        await open(page, { check: "checking", lang })
        const sheet = resultSheet(page)
        await sheet
          .locator("details.proof")
          .evaluate((proof: HTMLDetailsElement) => (proof.open = true))
        const heights = () =>
          sheet
            .locator(".draw-checks li")
            .evaluateAll((rows) =>
              rows.map((row) => Math.round(row.getBoundingClientRect().height * 10) / 10),
            )
        const waiting = await heights()
        await send(page, { check: "matched" })
        await expect(sheet.locator(".draw-checks .sk")).toHaveCount(0)
        expect(await heights(), `${width}px`).toEqual(waiting)
      })
    })

  for (const lang of languages)
    test(`fits a 360 px phone, with every sentence in line (${lang})`, async ({ browser }) => {
      const page = await browser.newPage({ viewport: { width: 360, height: 800 }, isMobile: true })
      for (const check of ["matched", "unchecked", "mismatched"] as const) {
        await open(page, { check, lang })
        const sheet = resultSheet(page)
        await sheet
          .locator("details.proof")
          .evaluate((proof: HTMLDetailsElement) => (proof.open = true))
        const layout = await sheet.evaluate((dialog) => {
          const body = dialog.querySelector(".sheet-body")!
          const limits = dialog.querySelector(".proof-limits")!
          return {
            overflow: body.scrollWidth - body.clientWidth,
            starts: new Set(
              [...dialog.querySelectorAll(".draw-checks li > :last-child")].map((e) =>
                Math.round(e.getBoundingClientRect().left),
              ),
            ).size,
            facts: [...dialog.querySelectorAll(".facts div")].map((row) =>
              Math.round(row.getBoundingClientRect().height),
            ),
            limits: Math.round(limits.getBoundingClientRect().height / 20),
          }
        })
        expect.soft(layout.overflow, check).toBeLessThanOrEqual(0)
        expect.soft(layout.starts, check).toBe(1)
        expect.soft(new Set(layout.facts).size, check).toBe(1)
        expect.soft(layout.limits, check).toBeLessThanOrEqual(3)
      }
    })

  test("a pull in the profile opens the saved answer", async ({ page }) => {
    await open(page, { check: "mismatched" }, "/profile")
    await page.getByText("Pulls", { exact: true }).click()
    await page.locator("#p-pulls").getByRole("button", { name: "Theron Owl" }).click()
    const sheet = resultSheet(page)
    await expect(sheet.getByRole("alert")).toBeVisible()
    await expect(sheet.locator(".sheet-actions")).toHaveCount(0)
    await page.keyboard.press("Escape")
    await expect(page.locator("#p-pulls").getByRole("button")).toBeFocused()
  })
})

test("the coin's Proof tab says what the proof cannot rule out", async ({ page }) => {
  await open(page, { purchase: "ready", coin: "10" })
  const coin = page.getByRole("dialog")
  await coin.getByRole("tab", { name: "Proof" }).click()
  await expect(coin.locator(".proof-limits")).toContainText("the proof can’t rule this out")
  await expect(coin.getByText("Block value")).toHaveCount(0)
})

test("the review list links to every screen", async ({ page }) => {
  await page.goto(origin + "/purchase-review")
  const hrefs = await page
    .getByRole("link", { name: "日本語" })
    .evaluateAll((links) => links.map((link) => link.getAttribute("href")!))
  const listed = hrefs.map((href) => new URL(href, origin).searchParams)
  for (const name of Object.keys(scenarios))
    expect(listed.some((params) => params.get("purchase") === name)).toBe(true)
  for (const name of Object.keys(refusals))
    expect(listed.some((params) => params.get("refused") === name)).toBe(true)
  for (const name of Object.keys(checks))
    expect(listed.some((params) => params.get("check") === name)).toBe(true)
  for (const href of hrefs) {
    const response = await page.request.get(origin + href)
    expect(response.status(), href).toBe(200)
  }
})
