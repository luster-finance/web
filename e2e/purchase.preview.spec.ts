// The purchase screens of the read-only pull request preview: sample data, a simulated wallet, no chain.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"

import { expect, type Browser, type Page } from "@playwright/test"

import { fixtureWallet } from "../scripts/design-review/data"
import { indexedPack } from "../scripts/pr-preview/pack-conditions"
import {
  checks,
  refusals,
  scenarios,
  type ScenarioName,
} from "../scripts/pr-preview/purchase-scenarios"
import { drawPrice } from "../src/gacha/draw-price"
import { proofLimits, sol, solAmount } from "../src/gacha/purchase-view"
import { message } from "../src/i18n/messages"
import { preparePurchaseOutput, recordPurchase } from "./purchase-evidence"
import { savedPurchase, savePurchases } from "./saved-purchase"
import { test } from "./test"

const origin = process.env.PR_PREVIEW_URL
test.skip(!origin, "Requires a server built with --mode pr-preview")

const languages = ["en", "ja", "zh-CN", "ko"] as const
const expectedFee = {
  en: "≈0.003 SOL",
  ja: "約0.003 SOL",
  "zh-CN": "约 0.003 SOL",
  ko: "약 0.003 SOL",
}
const returnedFeeLabel = {
  en: "+ Network costs (account rent is returned later)",
  ja: "+ ネットワーク費用(保管料は後で戻ります)",
  "zh-CN": "+ 网络费用（账户租金稍后退还）",
  ko: "+ 네트워크 비용(계정 보관료는 나중에 반환)",
}
const proofCopy = {
  en: {
    unavailable: "Proof not verified. History unavailable",
    mismatch: "Draw proof doesn’t match the purchase",
    alert: "Draw proof doesn’t match the purchase. This result can’t be confirmed.",
  },
  ja: {
    unavailable: "取引履歴を読めず、証明を検証できません",
    mismatch: "抽選の証明が購入記録と一致しません",
    alert: "抽選の証明が購入記録と一致しません。この結果は確認できません。",
  },
  "zh-CN": {
    unavailable: "无法读取交易历史，无法验证证明",
    mismatch: "抽取证明与购买记录不符",
    alert: "抽取证明与购买记录不符，无法确认此结果。",
  },
  ko: {
    unavailable: "거래 기록을 읽을 수 없어 증명 검증 불가",
    mismatch: "뽑기 증명이 구매 기록과 일치하지 않습니다",
    alert: "뽑기 증명이 구매 기록과 일치하지 않습니다. 이 결과를 확인할 수 없습니다.",
  },
}
/** What an unchecked block value says: the fact, then the reassurance. */
const uncheckedCopy = {
  en: [
    "This device didn’t get the same block value from 2 network providers.",
    " Your draw result and coin won’t change.",
  ],
  ja: [
    "この端末では、ブロックの値について2つの接続先の答えがそろいませんでした。",
    "抽選結果とコインは変わりません。",
  ],
  "zh-CN": ["此设备未能从 2 个网络服务获得相同的区块值。", "抽取结果和硬币不会改变。"],
  ko: [
    "이 기기에서는 네트워크 제공처 2곳에서 같은 블록 값을 받지 못했습니다.",
    " 추첨 결과와 코인은 바뀌지 않습니다.",
  ],
}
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
  const response = await page.goto(
    `${origin}${path}?${new URLSearchParams({ lang: "en", ...params })}`,
  )
  if (path === "/") await expect(page.locator("#m-action")).toHaveAttribute("data-signatures", "0")
  await page.evaluate(() => document.fonts.ready)
  return response!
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
    toast: page.locator(".operation-toast"),
    step: (value: string, timeout?: number) =>
      expect(action).toHaveAttribute("data-purchase-step", value, { timeout }),
    wallet: page.getByRole("dialog", { name: "Simulated wallet approval" }),
    signatures: () => action.getAttribute("data-signatures"),
  }
}

test("pack condition preview keeps returning through four alternating reads", async ({ page }) => {
  await page.clock.install()
  await open(page, { purchase: "ready", review: "pack-refund-reads" })
  const { action, toast, signatures } = panel(page)
  for (let read = 1; read <= 4; read++) {
    await expect
      .poll(async () => {
        if (Number(await action.getAttribute("data-review-refund-reads")) < read)
          await page.clock.runFor(1_000)
        return Number(await action.getAttribute("data-review-refund-reads"))
      })
      .toBeGreaterThanOrEqual(read)
    await expect(toast).toContainText("Returning")
    await expect(page.locator("dialog[data-opening-id]")).toHaveCount(0)
  }
  expect(await signatures()).toBe("0")
  expect(await action.getAttribute("data-purchase")).toBeNull()
})

test("pack condition preview exercises all three stalled opening states", async ({ page }) => {
  await page.clock.install()
  for (const state of ["pending", "ready", "arrives"]) {
    await open(page, { purchase: "ready", review: `pack-load-${state}` })
    const waiting = page.getByRole("dialog", { name: "Your pack", exact: true })
    const result = page.getByRole("region", { name: "Draw result" })
    await page.clock.runFor(4_000)
    if (state === "ready") await expect(result).toBeVisible()
    else {
      await expect(waiting.getByRole("status")).toHaveText(
        "You can close this and come back later.",
      )
      if (state === "pending") {
        await waiting.getByRole("button", { name: "Close", exact: true }).click()
        await expect(result).toHaveCount(0)
      } else {
        await page.clock.runFor(11_000)
        await expect(result).toBeVisible()
      }
    }
    await expect(waiting).toHaveCount(0)
    expect(await panel(page).signatures()).toBe("0")
    expect(await panel(page).action.getAttribute("data-purchase")).toBeNull()
  }
})

test("pack condition preview withholds an indexed coin until See it", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.clock.install()
  await open(page, { purchase: "ready", review: "pack-index-first" })
  const row = (signature: string) => page.locator(`#m-recent li[data-signature="${signature}"]`)
  await page.clock.runFor(4_000)
  const waiting = page.getByRole("dialog", { name: "Your pack", exact: true })
  await waiting.getByRole("button", { name: "Close", exact: true }).click()
  await expect(row("preview-earlier-pull")).toHaveCount(1)
  const indexed = await page.evaluate(async (signature) => {
    const response = await fetch("/api/v3/events?page=1&limit=50")
    const { items } = (await response.json()) as { items: { signature: string }[] }
    return items.some((item) => item.signature === signature)
  }, indexedPack.signature)
  expect(indexed).toBe(true)
  await expect(row("preview-later-pull")).toHaveCount(0)
  await expect(row(indexedPack.signature)).toHaveCount(0)
  await page.clock.runFor(11_000)
  const see = page.getByRole("button", { name: "See it", exact: true })
  await expect(see).toBeVisible()
  await expect(row("preview-later-pull")).toHaveCount(1)
  await expect(row(indexedPack.signature)).toHaveCount(0)
  await see.click()
  await page.clock.runFor(4_000)
  await expect(page.getByRole("region", { name: "Draw result" })).toBeVisible()
  await expect(row(indexedPack.signature)).toHaveCount(1)
  expect(await panel(page).signatures()).toBe("0")
  expect(await panel(page).action.getAttribute("data-purchase")).toBeNull()
})

const feeGeometry = (page: Page, serverHtml?: string) =>
  page.locator("#m-action").evaluate((action, serverHtml) => {
    const card = action.closest(".machine")!
    const row = action.querySelector(".network-cost")!
    const label = row.querySelector("dt")!
    const amount = row.querySelector("dd")!
    const button = action.querySelector("button")!
    const currentCost = [...amount.childNodes]
    if (serverHtml) {
      const server = new DOMParser().parseFromString(serverHtml, "text/html")
      amount.replaceChildren(...server.querySelector(".network-cost dd")!.childNodes)
    }

    const bounds = (element: Element) => element.getBoundingClientRect()
    const { paddingLeft, paddingRight, borderLeftWidth, borderRightWidth } = getComputedStyle(card)
    const left = bounds(card).left + parseFloat(paddingLeft) + parseFloat(borderLeftWidth)
    const right = bounds(card).right - parseFloat(paddingRight) - parseFloat(borderRightWidth)
    const textBoxes = (element: Element) => {
      const range = document.createRange()
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
      const boxes: DOMRect[] = []
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        range.selectNodeContents(node)
        for (const box of range.getClientRects()) if (box.width) boxes.push(box)
      }
      return boxes
    }
    const lines = (boxes: DOMRect[]) => new Set(boxes.map(({ top }) => top)).size
    const baseline = (element: Element) => {
      const marker = document.createElement("i")
      marker.style.cssText = "display:inline-block;width:0;height:0;overflow:hidden"
      element.prepend(marker)
      const y = bounds(marker).top
      marker.remove()
      return y
    }
    const labelBoxes = textBoxes(label)
    const amountBoxes = textBoxes(amount)
    const detail = label.querySelector(".rent-return-detail")
    const labelRight = Math.max(...labelBoxes.map((box) => box.right))
    const amountRight = Math.max(...amountBoxes.map((box) => box.right))
    const rowBounds = bounds(row)
    const amountBounds = bounds(amount)
    const buttonBounds = bounds(button)
    const geometry = {
      outside: Math.max(bounds(row).right, buttonBounds.right, labelRight, amountRight) - right,
      insets: [rowBounds.left - left, buttonBounds.left - left, right - buttonBounds.right],
      rowHeight: rowBounds.height,
      amountBox: [amountBounds.left, amountBounds.right],
      amountInset: right - amountRight,
      labelRoom: amountBounds.left - labelRight,
      labelLines: lines(labelBoxes),
      feeParts: detail && [lines(textBoxes(label.firstElementChild!)), lines(textBoxes(detail))],
      amountLines: lines(amountBoxes),
      baselineGap: baseline(label) - baseline(amount),
      button: [buttonBounds.left, buttonBounds.top - bounds(card).top, buttonBounds.width],
      loading: !!amount.querySelector(".sk"),
    }
    if (serverHtml) amount.replaceChildren(...currentCost)
    return geometry
  }, serverHtml)

for (const lang of languages)
  test(`the fee stays inside the card while the amount loads (${lang})`, async ({ browser }) => {
    await onEveryScreen(browser, async (page, { width }) => {
      for (const rent of ["before", "returned"]) {
        const at = `${lang} ${width}px rent=${rent}`
        const { action } = panel(page)
        const html = await (await open(page, { purchase: "ready", lang, rent })).text()
        await expect(page.locator(".network-cost")).toHaveCount(1)
        await expect(action.locator(".network-cost dd"), at).toHaveText(expectedFee[lang])
        const loaded = await feeGeometry(page)
        const loading = await feeGeometry(page, html)
        expect(loading.loading, at).toBe(true)
        await send(page, { scenario: "refunded" })
        await expect(page.locator(".operation-toast")).toBeVisible()
        const refunded = await feeGeometry(page)
        await send(page, { scenario: "cost-unreadable" })
        await expect(action.locator(".network-cost dd")).toHaveText("—")
        const unreadable = await feeGeometry(page)
        const states = { loading, loaded, refunded, "cost-unreadable": unreadable }
        for (const [state, geometry] of Object.entries(states)) {
          const where = `${at} state=${state}`
          expect.soft(geometry.outside, `${where}: right overflow in px`).toBeLessThanOrEqual(0)
          expect.soft(geometry.insets, where).toEqual([0, 0, 0])
          expect.soft(geometry.labelLines, where).toBeGreaterThanOrEqual(1)
          expect.soft(geometry.labelLines, where).toBeLessThanOrEqual(rent === "before" ? 1 : 2)
          expect.soft(geometry.feeParts, where).toEqual(rent === "returned" ? [1, 1] : null)
          if (rent === "returned" && lang === "zh-CN")
            expect.soft(geometry.labelLines, where).toBe(1)
          expect.soft(geometry.amountLines, where).toBe(1)
          expect.soft(geometry.amountInset, where).toBeCloseTo(0)
          expect.soft(geometry.labelRoom, where).toBeGreaterThanOrEqual(8)
          if (rent === "returned") expect.soft(geometry.baselineGap, where).toBeCloseTo(0)
          expect.soft(geometry.rowHeight, where).toBe(geometry.labelLines * 20)
          expect.soft(geometry.rowHeight, where).toBe(loaded.rowHeight)
          // The right-aligned dash has no visible left edge to preserve.
          if (state === "cost-unreadable")
            expect.soft(geometry.amountBox[1], where).toBe(loaded.amountBox[1])
          else expect.soft(geometry.amountBox, where).toEqual(loaded.amountBox)
          expect.soft(geometry.button, where).toEqual(loaded.button)
        }
        if (rent === "before") expect.soft(loaded.rowHeight, at).toBe(20)

        if (width < 1024) {
          await page.evaluate(() => scrollTo(0, document.body.scrollHeight))
          const bar = page.locator("#draw-bar")
          await expect(bar).toBeVisible()
          await expect(bar.locator(".network-cost")).toHaveCount(0)
          const room = () =>
            bar.evaluate((bar) => {
              const button = bar.querySelector("button")!.getBoundingClientRect()
              return [bar.clientHeight, button.height, button.left, button.right]
            })
          const before = await room()
          await send(page, { scenario: "ready" })
          await expect(action.locator("button")).toHaveText(message("Draw now", lang))
          expect.soft(await room(), at).toEqual(before)
          expect.soft(before[3], at).toBeLessThanOrEqual(width - 16)
        }

        if (lang === "en" && width === 360 && rent === "returned") {
          // Fixed-width text overflows on the old version while the parenthetical fits on its own.
          await action.locator(".network-cost dt").evaluate((label) => {
            label.style.fontFamily = "monospace"
            label.style.fontSize = "10px"
          })
          const wide = await feeGeometry(page)
          expect
            .soft(wide.outside, `${at}: wider fee label: right overflow in px`)
            .toBeLessThanOrEqual(0)
          expect.soft(wide.labelLines).toBe(2)
          expect.soft(wide.feeParts).toEqual([1, 1])
        }
      }
    })
  })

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
    const action = document.getElementById("m-action")!
    const button = action.querySelector("button")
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
          bar: phone && [bar.offsetHeight, barButton.offsetHeight, barButton.offsetWidth],
        },
        // Nothing on screen, and no room for it, below the button.
        below: action.getBoundingClientRect().bottom - button!.getBoundingClientRect().bottom,
        toOdds:
          machine.querySelector(".odds")!.getBoundingClientRect().top -
          button!.getBoundingClientRect().bottom,
        rooms: [room(button!), ...(phone ? [room(barButton)] : [])],
        same: !phone || button!.textContent === barButton.textContent,
        overflow: document.documentElement.scrollWidth - innerWidth,
        links: machine.querySelectorAll("a").length,
        warnings: machine.querySelectorAll(".notice, [role=alert]").length,
      })
    }
    return states
  }, names)

for (const lang of languages)
  test(`every state keeps one size, with nothing below the button (${lang})`, async ({
    browser,
  }) => {
    await onEveryScreen(browser, async (page, viewport) => {
      const at = `${lang} ${viewport.width}px`
      await open(page, { purchase: "ready", lang })
      const states = await measure(page, Object.keys(scenarios) as ScenarioName[])
      expect(states[0]!.size.button[3]).toBe(56)
      if (viewport.width < 1024) expect(states[0]!.size.bar).toEqual([88, 48, expect.any(Number)])
      for (const state of states) {
        const name = `${state.scenario} ${at}`
        expect.soft(state.size, name).toEqual(states[0]!.size)
        expect.soft(state.below, name).toBe(0)
        expect.soft(state.toOdds, name).toBeCloseTo(viewport.width < 1024 ? 11 : 12)
        for (const room of state.rooms) {
          expect.soft(Math.min(room.left, room.right), name).toBeGreaterThanOrEqual(0)
          expect.soft(room.lines, name).toBe(1)
        }
        expect.soft(state.same, `${name}: the bar says what the panel says`).toBe(true)
        expect.soft(state.overflow, name).toBeLessThanOrEqual(0)
        expect.soft(state.warnings, name).toBe(0)
        expect.soft(state.links, name).toBe(0)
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
        for (const { scenario, size } of states) {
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

/** The states that tell the buyer something. The unreadable ones only do when the buyer pressed. */
const told: Partial<Record<ScenarioName, { title: string; asked?: true }>> = {
  "refused-ready": { title: "You weren’t charged for the draw" },
  "refused-busy": { title: "You weren’t charged for the draw" },
  "refused-sold-out": { title: "You weren’t charged for the draw" },
  "refused-not-open": { title: "You weren’t charged for the draw" },
  "refused-unreadable": { title: "You weren’t charged for the draw" },
  unreadable: { title: "Can’t check now", asked: true },
  "cost-unreadable": { title: "Can’t check now", asked: true },
  "result-unknown": { title: "We can’t confirm the result yet" },
  "closed-history-unavailable": { title: "Purchase confirmed. Result unavailable." },
  "legacy-reload": { title: "This page is out of date" },
  "clock-paused": { title: "Draws are paused because the network clock is behind." },
  refunded: { title: "1.23456789 SOL returned" },
  refunding: { title: "Returning 1.23456789 SOL" },
  "signature-timeout": { title: "You weren’t charged for the draw" },
}

for (const lang of languages)
  test(`the preview URL switches the rendered fee, refund and proof together (${lang})`, async ({
    page,
  }) => {
    for (const rent of ["returned", "before"]) {
      const returned = rent === "returned"
      const params = { purchase: "refunded", lang, rent, paid: "1234567890" }
      const response = await page.request.get(`${origin}/?${new URLSearchParams(params)}`)
      expect(response.ok()).toBe(true)
      const html = await response.text()
      expect(html.includes('data-rent-returns="1"')).toBe(returned)
      const fee = returned
        ? returnedFeeLabel[lang]
        : message("+ Network costs (non-refundable)", lang)
      await open(page, params)
      const { toast, action } = panel(page)
      const renderedFee = await page.evaluate((markup) => {
        const rendered = new DOMParser().parseFromString(markup, "text/html")
        return rendered.querySelector(".network-cost dt")?.textContent
      }, html)
      expect(renderedFee).toBe(fee)
      await expect(action.locator(".network-cost dt")).toHaveText(fee)
      await expect(toast.locator(".toast-title")).toHaveText(message(told.refunded!.title, lang))
      await expect(toast.locator(".toast-detail")).toHaveText(
        message(
          returned
            ? "The draw didn’t finish in time. Account rent is returned after this draw’s accounts are closed. You don’t need to do anything. Network fees still apply."
            : "The draw didn’t finish in time. Network costs aren’t refunded. You can draw again.",
          lang,
        ),
      )
      await open(page, { check: "matched", lang, rent })
      const proof = page.locator("dialog[open] details.proof")
      await proof.locator("summary").click()
      await expect(proof.locator(".proof-limits")).toHaveText(message(proofLimits(returned), lang))
    }
  })

for (const lang of languages)
  test(`failures and refunds are told whole, clear of the button, the bar and the tabs (${lang})`, async ({
    browser,
  }) => {
    await onEveryScreen(browser, async (page, { width }) => {
      await open(page, { purchase: "ready", lang, paid: "1234567890" })
      const { button, toast } = panel(page)
      for (const name of Object.keys(scenarios) as ScenarioName[]) {
        await send(page, { scenario: "ready" })
        await expect(toast, `before ${name}`).toHaveCount(0)
        await send(page, { scenario: name })
        const { title, asked } = told[name] ?? {}
        await expect(toast, name).toHaveCount(title && !asked ? 1 : 0)
        if (!title) continue
        if (asked) await button.click()
        await expect(toast, name).toHaveCount(1)
        if (lang === "en") await expect(toast.locator(".toast-title")).toHaveText(title)
        const seen = await toast.evaluate(async (element) => {
          await Promise.all(element.getAnimations({ subtree: true }).map((a) => a.finished))
          const card = element.getBoundingClientRect()
          const content = element.querySelector(".toast-content")!
          const link = content.querySelector("a")
          return {
            inside: card.left >= 0 && card.right <= document.documentElement.clientWidth,
            cut: [content, ...content.children].some(
              (e) => e.scrollWidth > e.clientWidth || e.scrollHeight > e.clientHeight + 1,
            ),
            covers: ["#m-action button", "#draw-bar button", "#main-navigation"].filter((other) => {
              const { width, height, ...box } = document
                .querySelector(other)!
                .getBoundingClientRect()
                .toJSON() as DOMRect
              return (
                width &&
                height &&
                box.left < card.right &&
                box.right > card.left &&
                box.top < card.bottom &&
                box.bottom > card.top
              )
            }),
            link: link && [link.getBoundingClientRect().height, getComputedStyle(link).fontSize],
          }
        })
        if (name === "result-unknown") {
          const lines = await toast.locator(".toast-title").evaluate((title) => {
            const lineHeight = Number.parseFloat(getComputedStyle(title).lineHeight)
            return title.getBoundingClientRect().height / lineHeight
          })
          expect.soft(lines, `title at ${width}px`).toBeLessThanOrEqual(2.05)
        }
        const links =
          name === "result-unknown" || name === "closed-history-unavailable" || name === "refunded"
        expect.soft(seen, `${name} at ${width}px`).toEqual({
          inside: true,
          cut: false,
          covers: [],
          link: links ? [32, "12px"] : null,
        })
      }
    })
  })

test("the notice about another buyer leaves by itself and purchase endings stay", async ({
  context,
}) => {
  const names = [
    "busy",
    "refused-ready",
    "refused-busy",
    "unreadable",
    "result-unknown",
    "refunded",
  ]
  const toasts = await Promise.all(
    names.map(async (purchase) => {
      const page = await context.newPage()
      await open(page, { purchase, press: purchase === "unreadable" ? "1" : "" })
      const { button, toast } = panel(page)
      if (purchase === "busy") await button.click()
      await expect(toast, purchase).toHaveCount(1)
      return toast
    }),
  )
  await expect(toasts[0]!).toHaveCount(0, { timeout: 12_000 })
  for (const [i, toast] of toasts.slice(1).entries())
    await expect(toast, names[i + 1]).toHaveCount(1)
})

test("an unreadable pool is told only to a buyer who asked, and again only after it was closed", async ({
  page,
}) => {
  await open(page, { purchase: "unreadable" })
  const { button, toast, step, wallet, signatures } = panel(page)
  await step("unreadable")
  await page.waitForTimeout(500)
  await expect(toast).toHaveCount(0)
  await button.click()
  await expect(toast).toHaveText(/Can’t check now/)
  const first = await toast.elementHandle()
  await button.click()
  await step("unreadable")
  await page.waitForTimeout(500)
  expect(await first!.evaluate((element) => element.isConnected)).toBe(true)
  await expect(toast).toHaveCount(1)
  await toast.getByRole("button", { name: "Close" }).click()
  await expect(toast).toHaveCount(0)
  // Longer than one background read, which tells nothing.
  await page.waitForTimeout(6_000)
  await expect(toast).toHaveCount(0)
  await button.click()
  await expect(toast).toHaveCount(1)
  await send(page, { move: { pool: "open" } })
  await button.click()
  await expect(wallet).toBeVisible()
  expect(await signatures()).toBe("1")
  await expect(toast).toHaveCount(0)
})

test("a retry tells the buyer about unreadable conditions without repeating the old refusal", async ({
  page,
}) => {
  await open(page, { purchase: "refused-unreadable" })
  const { button, toast, step } = panel(page)
  await toast.getByRole("button", { name: "Close" }).click()
  await expect(toast).toHaveCount(0)
  await button.click()
  await step("preparing")
  await step("unreadable")
  await expect(toast).toContainText("Can’t check now")
  await expect(toast).not.toContainText("A network fee may have been charged.")
})

test("a refusal stays as it was told when the draw comes back", async ({ page }) => {
  await open(page, { purchase: "refused-busy" })
  const { button, toast } = panel(page)
  const first = await toast.elementHandle()
  await send(page, { move: { pool: "open" } })
  await expect(button).toHaveText("Draw now")
  await page.waitForTimeout(500)
  await expect(toast).toHaveCount(1)
  await expect(toast).toContainText("You weren’t charged for the draw")
  expect(await first!.evaluate((element) => element.isConnected)).toBe(true)
})

test("a completed refund keeps its link until the buyer tries a new draw", async ({ page }) => {
  await open(page, { purchase: "refunded" })
  const { button, toast, step } = panel(page)
  await expect(toast).toHaveCount(1)
  await send(page, { move: { pool: "unreadable" } })
  await step("unreadable", 20_000)
  await expect(toast).toContainText("returned")
  await expect(toast.getByRole("link", { name: "Transaction" })).toBeVisible()
  await button.click()
  await step("unreadable")
  await expect(toast).toContainText("Can’t check now")
  await expect(toast.getByRole("link", { name: "Transaction" })).toHaveCount(0)
})

test("what was told once is not told again in another language", async ({ page }) => {
  await open(page, { purchase: "refunded" })
  const { toast } = panel(page)
  const first = await toast.elementHandle()
  await page.evaluate(() => {
    document.documentElement.lang = "ja"
    document.dispatchEvent(new Event("luster-display"))
  })
  await page.waitForTimeout(500)
  await expect(toast).toHaveCount(1)
  expect(await first!.evaluate((element) => element.isConnected)).toBe(true)
})

test("a refund and a refusal stay when the buyer leaves Gacha", async ({ page }) => {
  const tab = (path: string) => page.locator(`#main-navigation a[data-locale-path="${path}"]`)
  for (const [purchase, stays] of [
    ["refused-ready", true],
    ["unreadable", false],
    ["result-unknown", false],
    ["refused-busy", true],
    ["refunded", true],
  ] as const) {
    await open(page, { purchase, press: purchase === "unreadable" ? "1" : "" })
    const { button, toast } = panel(page)
    await expect(toast, purchase).toHaveCount(1)
    await tab("/market").click()
    await expect(page.locator("#market-left")).toBeVisible()
    await page.waitForTimeout(300)
    await expect(toast, purchase).toHaveCount(stays ? 1 : 0)
    await tab("/").click()
    await expect(button).toBeVisible()
    if (purchase === "refunded") await expect(toast).toHaveCount(1)
  }
})

test("the same timeout toast loses its retry on sold out and on leaving for Profile", async ({
  page,
}) => {
  await open(page, { purchase: "signature-timeout" })
  const { toast } = panel(page)
  const detail = toast.locator(".toast-detail")
  const close = toast.getByRole("button", { name: "Close" })
  const announcement = toast.getByRole("status")
  const text = "Your wallet didn’t respond, so we stopped the purchase."
  await expect(detail).toHaveText(`${text} You can draw again.`)
  await expect(announcement).toContainText(text)
  await expect(announcement).not.toContainText("You can draw again.")
  await toast.evaluate((element) => ((element as HTMLElement).dataset.sameNotice = ""))
  await close.focus()
  await send(page, { move: { pool: "soldOut" } })
  await expect(detail).toHaveText(text)
  await expect(close).toBeFocused()
  await expect(announcement).not.toContainText("You can draw again.")
  await send(page, { move: { pool: "open" } })
  await expect(detail).toHaveText(`${text} You can draw again.`)
  await page.locator('#main-navigation a[data-locale-path="/profile"]').click()
  await expect(page).toHaveURL((url) => url.pathname === "/profile")
  await expect(detail).toHaveText(text)
  await expect(toast).toHaveAttribute("data-same-notice", "")
  await expect(announcement).not.toContainText("You can draw again.")
})

test("the next draw takes the last notice away", async ({ page }) => {
  await open(page, { purchase: "refunded" })
  const { button, toast, wallet } = panel(page)
  await expect(toast).toHaveCount(1)
  await button.click()
  await expect(toast).toHaveCount(0)
  await expect(wallet).toBeVisible()
})

test("a refund that comes while a coin is open is there once it closes", async ({ browser }) => {
  await onEveryScreen(browser, async (page) => {
    await page.clock.install()
    await open(page, { purchase: "ready", ending: "refunded", wait: "3" })
    const { button, toast, wallet } = panel(page)
    const show = (visible: boolean) =>
      page.evaluate((hide) => {
        Object.defineProperty(document, "hidden", { configurable: true, value: hide })
        document.dispatchEvent(new Event("visibilitychange"))
      }, !visible)
    await button.click()
    await show(false)
    // Hold the sample's refund clock while the buyer opens the other coin. UI timers still run.
    const beforeRefund = Date.now()
    await page.clock.setFixedTime(beforeRefund)
    await wallet.getByRole("button", { name: "Approve once" }).click()
    // The wallet gives focus back to the page as it closes.
    await expect(wallet).toBeHidden()
    // Give a slow buyer longer to open the coin than the sample would take to complete the refund.
    await page.clock.runFor(10_000)
    await page.locator("#m-recent > li:not([aria-hidden]) button").first().focus()
    await page.keyboard.press("Enter")
    const coin = page.locator("dialog[open]:has(.coin-view)")
    await expect(coin).toBeVisible()
    await show(true)
    const pack = page.getByRole("dialog", { name: "Open your pack" })
    await expect(pack).toBeVisible()
    await page.clock.setFixedTime(beforeRefund + 7_000)
    await expect(pack).toHaveCount(0)
    await expect(button).toHaveText("Draw now")
    await page.keyboard.press("Escape")
    await expect(coin).toHaveCount(0)
    await expect(toast).toBeVisible()
    await expect(toast).toHaveText(/0\.00012 SOL returned/)
  })
})

for (const lang of languages)
  test(`a refund stays in the pulls, with no result to open (${lang})`, async ({ browser }) => {
    await onEveryScreen(browser, async (page, { width }) => {
      for (const paid of [drawPrice()!, 1_234_567_890]) {
        await open(
          page,
          { check: "matched", ending: "refunded", paid: String(paid), lang },
          "/profile",
        )
        await page.locator("input[value=pulls]").check({ force: true })
        const rows = page.locator("#p-pulls .rows li")
        await expect(rows).toHaveCount(2)
        const refund = rows.nth(1)
        const words = { en: "Refunded", ja: "返金済み", "zh-CN": "已退款", ko: "환불 완료" }[lang]
        await expect(refund.getByText(`${words} ${sol(paid)}`, { exact: true })).toBeVisible()
        const names = await rows.evaluateAll((items) =>
          items.map((item) => {
            const { fontFamily, fontSize, fontWeight, color } = getComputedStyle(
              item.querySelector(".grow > :first-child")!,
            )
            return { fontFamily, fontSize, fontWeight, color }
          }),
        )
        await expect(refund.locator(".grow > :first-child")).toHaveText("Luster Coin Pack")
        expect(names[1], "the pack is named the way a coin is").toEqual(names[0])
        await expect(refund.locator("img")).toHaveCSS("object-fit", "contain")
        await expect(refund.getByRole("link")).toHaveCount(1)
        await expect(refund.getByRole("button")).toHaveCount(0)
        const row = await refund.evaluate((item, digits) => {
          const range = document.createRange()
          const text = item.querySelector(".refund")!.firstChild as Text
          const amount = text.data.indexOf(digits)
          range.setStart(text, amount)
          range.setEnd(text, text.data.length)
          const lines = new Set([...range.getClientRects()].map(({ top }) => top)).size
          range.selectNodeContents(item.querySelector(".refund")!)
          const words = range.getBoundingClientRect()
          const time = item.querySelector("time")!.getBoundingClientRect()
          return {
            lines,
            overflow: item.scrollWidth > item.clientWidth,
            overlaps: words.right > time.left && words.top < time.bottom && words.bottom > time.top,
          }
        }, solAmount(paid))
        expect(row, `${paid} ${lang} at ${width}px`).toEqual({
          lines: 1,
          overflow: false,
          overlaps: false,
        })
      }
    })
  })

test("the price and a refund show what they are given, never a fixed amount", async ({ page }) => {
  await open(page, { purchase: "refunded", paid: "1234567890" })
  const { action, toast } = panel(page)
  await expect(page.locator("#m-price")).toHaveText(sol(drawPrice()!))
  await expect(toast).toContainText("1.23456789 SOL returned")
  await send(page, { scenario: "refunding" })
  await expect(toast).toContainText("Returning 1.23456789 SOL")
  await expect(action.locator(".network-cost dd")).toHaveText(expectedFee.en)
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
    [{ pool: "busy" }, "Draw now"],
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
    await expect(button).toHaveAttribute("data-look", name.endsWith("busy") ? "draw" : "blocked")
    await send(page, { move: { pool: "open", intake: "open" } })
    await expect(button, name).toHaveText("Draw now")
    await expect(wallet).toHaveCount(0)
    expect(await signatures()).toBe("0")
  }
})

for (const [refused, label] of [
  ["busy", "Draw now"],
  ["ready", "Draw now"],
  ["sold-out", "All coins drawn"],
  ["not-open", "Not open now"],
  ["unreadable", "Draw now"],
] satisfies [keyof typeof refusals, string][])
  test(`a refused purchase shows the pool as it is now: ${refused}`, async ({ page }) => {
    await open(page, { purchase: "ready", refused })
    const { button, toast, wallet, signatures } = panel(page)
    await button.click()
    await wallet.getByRole("button", { name: "Approve once" }).click()
    await expect(toast).toContainText("You weren’t charged for the draw")
    await expect(button).toHaveText(label)
    expect(await signatures()).toBe("1")
  })

test("two refusals in a row wait for the buyer", async ({ page }) => {
  await open(page, { purchase: "ready", refused: "twice" })
  const { button, wallet, signatures, step } = panel(page)
  await button.click()
  await wallet.getByRole("button", { name: "Approve once" }).click()
  await step("ready")
  await button.click()
  await wallet.getByRole("button", { name: "Approve once" }).click()
  await step("unreadable")
  await button.click()
  await expect(button).toHaveText("Draw now")
  expect(await signatures()).toBe("2")
  await expect(wallet).toHaveCount(0)
})

test("without a quote Draw now retries on each press without opening the wallet", async ({
  page,
}) => {
  await open(page, { purchase: "ready", ending: "unprepared" })
  const { button, wallet, signatures, step } = panel(page)
  await button.click()
  await step("preparing")
  await step("unreadable")
  // Longer than one background read, which must not bring the draw back.
  await page.waitForTimeout(6_000)
  await step("unreadable")
  await button.click()
  await step("preparing")
  await step("unreadable")
  await expect(wallet).toHaveCount(0)
  expect(await signatures()).toBe("0")
})

test("checking an unknown result again makes no new purchase", async ({ page }) => {
  await open(page, { purchase: "ready", ending: "unknown" })
  const { action, button, toast, wallet, signatures, step } = panel(page)
  await button.click()
  await wallet.getByRole("button", { name: "Approve once" }).click()
  const pack = page.getByRole("dialog", { name: "Open your pack" })
  await pack.getByRole("button", { name: "Skip" }).click()
  await step("resultUnknown")
  await expect(toast).toContainText("Checking again won’t charge you.")
  const purchase = await action.getAttribute("data-purchase")
  const link = await toast.getByRole("link").getAttribute("href")
  await toast.getByRole("button", { name: "Check again" }).click()
  await expect(pack).toBeVisible()
  expect(await signatures()).toBe("1")
  expect(await action.getAttribute("data-purchase")).toBe(purchase)
  await expect(toast).toContainText("Checking again won’t charge you.")
  await expect(toast.getByRole("link")).toHaveAttribute("href", link!)
})

test("the draw button stays silent while the pack takes focus", async ({ page }) => {
  await open(page, { purchase: "ready" })
  const { action, button, wallet, step } = panel(page)
  await button.evaluate((element) => {
    const changes: string[] = []
    Object.assign(window, { drawChanges: changes })
    new MutationObserver(() => changes.push(element.textContent!)).observe(element, {
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["aria-disabled", "data-look"],
      subtree: true,
    })
  })
  await send(page, { move: { pool: "busy" } })
  await step("busy")
  await send(page, { move: { pool: "open" } })
  await step("ready")
  const first = await button.elementHandle()
  await button.press("Enter")
  await wallet.getByRole("button", { name: "Approve once" }).click()
  await expect(page.getByRole("button", { name: "Open the pack" })).toBeFocused()
  await expect(button).toHaveText("Draw now")
  await expect(action.getByRole("status")).toBeEmpty()
  expect(await first!.evaluate((element) => element.isConnected)).toBe(true)
  const changes = await page.evaluate(() => Reflect.get(window, "drawChanges"))
  expect(changes).toEqual([])
})

test("a delivered purchase opens to its result, and Draw again starts from the panel", async ({
  page,
}) => {
  await open(page, { purchase: "ready" })
  const { button, wallet, signatures } = panel(page)
  await button.click()
  await wallet.getByRole("button", { name: "Approve once" }).click()
  const pack = page.getByRole("dialog", { name: "Open your pack" })
  await expect(pack).toHaveAttribute("data-phase", "idle")
  await pack.getByRole("button", { name: "Open the pack", exact: true }).press("Enter")
  const result = page.getByRole("dialog", { name: "Theron Owl" })
  await result.getByText("Proof", { exact: true }).click()
  await expect(result.locator(".draw-checks")).toContainText("Block value matches")
  await result.getByRole("button", { name: "Draw again" }).click()
  await expect(result).toHaveCount(0)
  await expect(wallet).toBeVisible()
  expect(await signatures()).toBe("2")
})

test("a buyer who signed in by email goes from Draw now and Draw again straight to the pack", async ({
  page,
}) => {
  await open(page, { purchase: "ready", login: "email", wait: "3" })
  const { action, button, wallet, signatures } = panel(page)
  const pack = page.getByRole("dialog", { name: "Open your pack" })
  const result = page.getByRole("dialog", { name: "Theron Owl" })
  await expect(action.locator(".network-cost dd")).toHaveText(expectedFee.en)
  await button.click()
  await expect(pack).toBeVisible()
  await pack.getByRole("button", { name: "Skip" }).click()
  await expect(result.locator("#result-draw-cost .draw-cost-fee")).toHaveText(expectedFee.en)
  await result.getByRole("button", { name: "Draw again" }).click()
  await expect(result).toHaveCount(0)
  // A simulated approval would hold the second pack back.
  await expect(pack).toBeVisible()
  await expect(wallet).toHaveCount(0)
  expect(await signatures()).toBe("2")
})

test.describe(() => {
  test.use({ hasTouch: true })

  for (const [index, input] of ["Enter", "Space", "tap"].entries())
    test(`handles sign-in updates (${27 + index})`, async ({ page }) => {
      await open(page, { purchase: "ready", login: "email" })
      const { action, button, wallet, signatures } = panel(page)
      await expect(action.locator(".network-cost dd")).toHaveText(expectedFee.en)
      if (input === "tap") await button.tap()
      else await button.press(input)
      await expect(page.getByRole("dialog", { name: "Open your pack" })).toBeVisible()
      await expect(wallet).toHaveCount(0)
      expect(await signatures()).toBe("1")
    })
})

test.describe(() => {
  test.use({ hasTouch: true })
  test.skip(({ browserName }) => browserName !== "webkit")

  for (const [index, { path, tap }] of [
    { path: "/", tap: false },
    { path: "/", tap: true },
    { path: "/market", tap: false },
    { path: "/market", tap: true },
  ].entries())
    test(`handles sign-in updates (${34 + index})`, async ({ page }) => {
      const params = { purchase: "ready", login: "email" }
      await open(page, params, path)
      const { action, button, wallet, signatures } = panel(page)
      const control = path === "/" ? button : page.locator("#content a[data-free-draw]").first()
      if (path === "/") await expect(action.locator(".network-cost dd")).toHaveText(expectedFee.en)
      else {
        await expect(page.locator(".draw-cost-fee").first()).toHaveText(expectedFee.en)
        await control.evaluate((link, params) => {
          const url = new URL((link as HTMLAnchorElement).href)
          for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
          link.setAttribute("href", url.href)
        }, params)
      }
      await control.focus()
      const modifier = path === "/" ? "" : "Alt+"
      await page.keyboard.press(modifier + "Shift+Tab")
      await page.keyboard.press(modifier + "Tab")
      await expect(control).toBeFocused()
      if (tap) await control.tap()
      else await control.click()
      await expect(page.getByRole("dialog", { name: "Open your pack" })).toBeVisible({
        timeout: 8_000,
      })
      await expect(wallet).toHaveCount(0)
      expect(await signatures()).toBe("1")
    })
})

for (const fee of ["late", "raised"])
  test(`a buyer who signed in by email approves a fee that is ${fee}`, async ({ page }) => {
    await open(page, { purchase: "ready", login: "email", fee })
    const { action, button, wallet } = panel(page)
    if (fee === "late") await expect(action.locator(".network-cost .sk")).toBeVisible()
    else await expect(action.locator(".network-cost dd")).toHaveText(expectedFee.en)
    await button.click()
    await expect(wallet).toBeVisible()
  })

test("Draw again beside a dash for its fee asks a buyer who signed in by email to approve once", async ({
  page,
}) => {
  let unreadable = false
  await page.route("**/api/design-rpc?*", (route) =>
    unreadable && route.request().postDataJSON().method === "getMinimumBalanceForRentExemption"
      ? route.fulfill({ status: 503 })
      : route.continue(),
  )
  // The page keeps the clock it loads with to age the answer it shares.
  await page.clock.install()
  await open(page, { purchase: "ready", login: "email", wait: "3" })
  const { action, button, wallet, signatures } = panel(page)
  const pack = page.getByRole("dialog", { name: "Open your pack" })
  const result = page.getByRole("dialog", { name: "Theron Owl" })
  await expect(action.locator(".network-cost dd")).toHaveText(expectedFee.en)
  await button.click()
  await expect(pack).toHaveAttribute("data-phase", "idle")
  // The answer the pages share is now too old, so the result asks for its own.
  // The clock keeps running, because the purchase may still be sending and measures its progress from then.
  unreadable = true
  await page.clock.setSystemTime(Date.now() + 61_000)
  await pack.getByRole("button", { name: "Skip" }).click()
  await expect(result.locator("#result-draw-cost .draw-cost-fee")).toHaveText("—")
  const again = result.getByRole("button", { name: "Draw again" })
  await expect(again).not.toHaveAttribute("aria-disabled")
  unreadable = false
  await again.click()
  await expect(result).toHaveCount(0)
  await expect(wallet).toBeVisible()
  await expect(pack).toHaveCount(0)
  await wallet.getByRole("button", { name: "Approve once" }).click()
  await expect(pack).toBeVisible()
  await expect(wallet).toHaveCount(0)
  expect(await signatures()).toBe("2")
})

for (const { name, actual, expected, wait } of [
  { name: "fast settlement", actual: "won", expected: "won", wait: "1" },
  { name: "slow settlement", actual: "won", expected: "won", wait: "7" },
  { name: "a refund", actual: "refunded", expected: "refunded", wait: "1" },
  { name: "an underpaid refund", actual: "refunded", expected: "refunded", wait: "1" },
  { name: "an unreadable refund", actual: "refunded", expected: "refunded", wait: "1" },
  { name: "an unexpected refund", actual: "refunded", expected: "won", wait: "1" },
  { name: "an unexpected win", actual: "won", expected: "refunded", wait: "1" },
] as const) {
  test(`purchase evidence reports ${name}`, async ({ page }, info) => {
    const cost = drawPrice()!
    // The preview never writes a receipt. Supply the saved record for the same sample ticket.
    const receipt = savedPurchase(fixtureWallet, {
      serial: 1,
      ticket: "9pQmZ4vYcN8sKdE2wXbT6hRfL3gJuA7yPnMoV5iC4RtZ",
      slot: 531_963_436,
    })
    const signed = { ticket: receipt.ticket, signature: "2".repeat(88) }
    await savePurchases(
      page,
      fixtureWallet,
      actual === "won" ? [receipt] : [],
      actual === "refunded"
        ? [{ ticket: signed.ticket, paid: cost, at: Date.now(), signature: "4".repeat(88) }]
        : [],
    )
    await open(page, {
      purchase: "ready",
      wait,
      ending: actual === "won" ? "delivered" : "refunded",
    })
    const { action, button, toast, wallet } = panel(page)
    const out = info.outputDir
    const before = 1_000_000_000
    const signatures = { asked: 0, given: 0 }
    let refundReads = 0
    let secondsBeforeRecordingRefund = 0
    const options = {
      page,
      out,
      buyer: fixtureWallet,
      expected,
      async approve() {
        const started = Date.now()
        await button.click()
        await wallet.getByRole("button", { name: "Approve once" }).click()
        Object.assign(signatures, { asked: 1, given: 1 })
        if (name === "a refund") {
          const pack = page.getByRole("dialog", { name: "Open your pack" })
          await expect(toast).toContainText(`${sol(cost)} returned`)
          await expect(pack).toHaveCount(0)
          secondsBeforeRecordingRefund = (Date.now() - started) / 1_000
        }
      },
      balance: async () => before - (signatures.given ? cost + 10_000 : 0),
      async settlementSlot(signature: string) {
        expect(signature).toBe(receipt.signature)
        return receipt.slot + 8
      },
      async refundTransaction(signature: string) {
        expect(signature).toBe("4".repeat(88))
        refundReads++
        if (name === "an unreadable refund" || (name === "a refund" && refundReads === 1))
          throw new Error("HTTP 429")
        const fee = 5_000
        if (name === "an underpaid refund")
          return {
            transaction: {
              message: { accountKeys: [{ pubkey: signed.ticket }, { pubkey: fixtureWallet }] },
            },
            meta: {
              err: null,
              preBalances: [before, before],
              postBalances: [before - fee, before + cost - 1],
              fee,
            },
          }
        return {
          transaction: { message: { accountKeys: [{ pubkey: fixtureWallet }] } },
          meta: {
            err: null,
            preBalances: [before],
            postBalances: [before + cost + 1_000 - fee],
            fee,
          },
        }
      },
      signatures,
      purchase: () => (signatures.given ? signed : undefined),
      verifySubmission: () => expect(action).toHaveAttribute("data-signatures", "1"),
    }
    const failure =
      name === "an underpaid refund"
        ? "The refund credited less than the purchase price"
        : name === "an unreadable refund"
          ? "Could not verify the refund amount"
          : expected !== actual
            ? `Expected ${expected}, saw ${actual}`
            : null
    const run = recordPurchase(options)
    if (failure) {
      await expect(run).rejects.toThrow(failure)
      const report = JSON.parse(readFileSync(`${out}/purchase-failure.json`, "utf8"))
      expect(report).toMatchObject({
        outcome: actual,
        purchaseSignature: signed.signature,
        ticket: signed.ticket,
        stages: expect.arrayContaining([expect.objectContaining({ step: "confirming" })]),
      })
      if (name === "an unreadable refund") {
        expect(refundReads).toBe(3)
        expect(report.refund).toEqual({ status: "unverified", paid: cost })
      }
      if (name === "an underpaid refund") {
        expect(refundReads).toBe(1)
        expect(report.refund).toMatchObject({ status: "measured", returned: cost - 1, feePaid: 0 })
      }
      expect(() => readFileSync(`${out}/purchase.json`, "utf8")).toThrow()
      return
    }

    await run
    const report = JSON.parse(readFileSync(`${out}/purchase.json`, "utf8"))
    expect(report).toMatchObject({
      outcome: actual,
      ticket: signed.ticket,
      purchaseSignature: signed.signature,
    })
    if (actual === "refunded") {
      expect(refundReads).toBe(2)
      expect(report.refund.seconds - secondsBeforeRecordingRefund).toBeLessThan(4)
      expect(report).toMatchObject({
        refund: {
          paid: cost,
          returned: cost + 1_000,
          walletDelta: cost - 4_000,
          feePaid: 5_000,
          beyondPrice: 1_000,
          seconds: expect.any(Number),
        },
        times: { delivered: null, refunded: expect.any(String) },
        balance: null,
        slots: null,
        serial: null,
        checks: null,
      })
      expect(report.times.refunding).toEqual(expect.any(String))
      expect(Date.parse(report.times.refunded)).toBeGreaterThanOrEqual(
        Date.parse(report.times.refunding),
      )
    } else {
      expect(report).toMatchObject({
        serial: receipt.serial,
        slots: { between: 8 },
        times: {
          confirming: expect.any(String),
          drawing: wait === "1" ? null : expect.any(String),
          delivered: expect.any(String),
        },
        checks: expect.arrayContaining(["Block value matches 2 network providers"]),
      })
    }
  })
}

test("purchase evidence accepts an empty output directory and preserves previous records", () => {
  const info = test.info()
  const empty = info.outputPath("empty")
  mkdirSync(empty, { recursive: true })
  expect(() => preparePurchaseOutput(empty)).not.toThrow()
  for (const file of ["purchase.json", "purchase-failure.json", "result.png"]) {
    const used = info.outputPath(file.replace(".", "-"))
    mkdirSync(used)
    writeFileSync(`${used}/${file}`, "earlier record")
    expect(() => preparePurchaseOutput(used)).toThrow(`DRAW_OUT already contains ${file}`)
    expect(readFileSync(`${used}/${file}`, "utf8")).toBe("earlier record")
  }
})

test("a coin that arrives while another sheet is open covers it and gives it back", async ({
  page,
}) => {
  await open(page, { purchase: "ready", wait: "7" })
  const { button, wallet } = panel(page)
  const show = (visible: boolean) =>
    page.evaluate((hide) => {
      Object.defineProperty(document, "hidden", { configurable: true, value: hide })
      document.dispatchEvent(new Event("visibilitychange"))
    }, !visible)
  await button.click()
  await show(false)
  await wallet.getByRole("button", { name: "Approve once" }).click()
  // The wallet gives focus back to the page as it closes.
  await expect(wallet).toBeHidden()
  const pull = page.locator("#m-recent > li:not([aria-hidden]) button").first()
  const name = await pull.locator(".pull-text b").textContent()
  await pull.focus()
  await page.keyboard.press("Enter")
  const coin = page.locator("dialog[open]:has(.coin-view)")
  const proof = coin.getByRole("tab", { name: "Proof" })
  await proof.click()
  await show(true)
  const pack = page.getByRole("dialog", { name: "Open your pack" })
  await expect(pack.getByRole("button", { name: "Open the pack", exact: true })).toBeVisible()
  // In front, with the buyer's sheet still open behind it.
  await expect(pack.getByRole("button", { name: "Open the pack" })).toBeFocused()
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
] as const)
  test(`a wallet with ${balance} SOL ${opens ? "is asked to add some" : "goes on to the wallet"}`, async ({
    page,
  }) => {
    await open(page, { purchase: "ready", balance, ...(opens && { login: "email" }) })
    const { button, wallet, signatures } = panel(page)
    const sheet = page.getByRole("dialog", { name: "Add SOL" })
    await button.click()
    await expect(opens ? sheet : wallet).toBeVisible()
    await expect(opens ? wallet : sheet).toHaveCount(0)
    expect(await signatures()).toBe(opens ? "0" : "1")
    if (!opens) return
    await expect(sheet).toContainText(
      `You need ${balance === "short" ? "0.000000001 SOL" : "0.0035 SOL"} more to draw.`,
    )
    await expect(button).toHaveText("Draw now")
    for (const width of [360, 390, 1440]) {
      await page.setViewportSize({ width, height: 844 })
      const line = await sheet.locator(".deposit-balance").evaluate((p) => ({
        height: p.getBoundingClientRect().height,
        fits: p.scrollWidth <= p.clientWidth,
      }))
      expect(line.fits, `the balance at ${width}px fits`).toBe(true)
      expect(line.height, `the balance at ${width}px stays on one line`).toBeLessThan(25)
    }
    await page.keyboard.press("Escape")
    await expect(button).toBeFocused()
  })

test("an unreadable balance stops before the wallet", async ({ page }) => {
  await open(page, { purchase: "ready", balance: "unreadable" })
  const { button, wallet, toast, signatures } = panel(page)
  await button.click()
  await expect(toast).toContainText("Can’t check now")
  await expect(button).toHaveText("Draw now")
  await expect(wallet).toHaveCount(0)
  await expect(page.getByRole("dialog", { name: "Add SOL" })).toHaveCount(0)
  expect(await signatures()).toBe("0")
})

test("more SOL is not asked for while the buyer cannot draw", async ({ page }) => {
  await open(page, { purchase: "ready", balance: "empty" })
  const { button } = panel(page)
  for (const [move, label] of [
    [{ pool: "busy" }, "Draw now"],
    [{ pool: "soldOut" }, "All coins drawn"],
    [{ intake: "paused" }, "Not open now"],
    [{ pool: "unreadable" }, "Draw now"],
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
  const { button, toast, wallet, step } = panel(page)
  await button.click()
  await wallet.getByRole("button", { name: "Approve once" }).click()
  await step("refunding")
  await expect(toast).toContainText("Returning 1.23456789 SOL")
  await expect(toast).toContainText("1.23456789 SOL returned")
  await expect(button).toHaveText("Draw now")
  await expect(page.locator(".result-card, .draw-checks")).toHaveCount(0)
})

const resultSheet = (page: Page) =>
  page.locator("dialog[open]").filter({ has: page.locator(".result-card") })

test.describe("the block check in the proof", () => {
  test("the preview opens each draw proof state from its URL", async ({ page }) => {
    for (const state of ["checking", "unavailable", "mismatch"] as const) {
      await open(page, { "draw-proof": state })
      const sheet = resultSheet(page)
      const proof = sheet.locator("details.proof")
      await expect(proof).toHaveJSProperty("open", true)
      await expect(proof.locator(".draw-checks li:first-child span:last-child")).toHaveText(
        state === "checking" ? "Checking draw proof…" : proofCopy.en[state],
      )
      await expect(proof.locator(".draw-checks li").nth(1)).toContainText("Block value matches")
      await expect(proof.getByText("Draw calculation verified")).toHaveCount(0)
      await expect(sheet.getByRole("alert")).toHaveCount(state === "mismatch" ? 1 : 0)
    }
    await open(page, { "draw-proof": "unknown" })
    await expect(resultSheet(page)).toHaveCount(0)
    await expect(page.locator(".account button")).toHaveText("Sign in", { ignoreCase: true })
  })

  for (const lang of languages)
    test(`the unavailable draw proof stays on one line without moving the details (${lang})`, async ({
      browser,
    }) => {
      await onEveryScreen(browser, async (page, { width }) => {
        await open(page, { "draw-proof": "checking", lang })
        const sheet = resultSheet(page)
        const proof = sheet.locator("details.proof")
        await expect(proof).toHaveJSProperty("open", true)
        const status = proof.locator(".draw-checks li:first-child span:last-child")
        await expect(status).toHaveText(message("Checking draw proof…", lang))
        await sheet.evaluate((dialog) =>
          Promise.all(dialog.getAnimations().map((animation) => animation.finished)),
        )
        const layout = () =>
          proof.evaluate((element) => {
            const bounds = element.getBoundingClientRect()
            const row = element.querySelector(".draw-checks li:first-child span:last-child")!
            const range = document.createRange()
            range.selectNodeContents(row)
            const boxes = [...range.getClientRects()]
            const top = (part: string) =>
              element.querySelector(part)!.getBoundingClientRect().top - bounds.top
            return {
              lines: new Set(boxes.map((box) => box.top)).size,
              overflow: Math.max(0, ...boxes.map((box) => box.right - bounds.right)),
              facts: top(".facts"),
              limits: top(".proof-limits"),
            }
          })
        const checking = await layout()
        expect(checking.lines, `${lang} ${width}px checking`).toBe(1)
        expect(checking.overflow, `${lang} ${width}px checking`).toBe(0)
        await send(page, { drawProof: "unavailable" })
        await expect(status).toHaveText(proofCopy[lang].unavailable)
        const unavailable = await layout()
        const at = `${lang} ${width}px unavailable`
        expect(unavailable.lines, at).toBe(1)
        expect(unavailable.overflow, at).toBe(0)
        expect(Math.abs(unavailable.facts - checking.facts), `${at}: facts`).toBeLessThan(0.1)
        expect(Math.abs(unavailable.limits - checking.limits), `${at}: limits`).toBeLessThan(0.1)

        await open(page, { "draw-proof": "mismatch", lang })
        const result = resultSheet(page)
        await expect(result.locator(".draw-checks li:first-child span:last-child")).toHaveText(
          proofCopy[lang].mismatch,
        )
        await expect(result.getByRole("alert")).toHaveText(proofCopy[lang].alert)
      })
    })

  for (const lang of languages)
    test(`an unchecked block value reassures only while the draw proof stands (${lang})`, async ({
      page,
    }) => {
      const [fact, reassurance] = uncheckedCopy[lang]
      const rows = resultSheet(page).locator(".draw-checks li span:last-child")
      const says = (proof: string, block: string) =>
        // Compared as it is, because a matcher for text would forgive a missing or doubled space.
        expect
          .poll(async () => (await rows.allTextContents()).slice(0, 2))
          .toEqual([message(proof, lang), block])

      await open(page, { check: "unchecked", lang })
      await says("Draw calculation verified with Luster’s proof", fact + reassurance)
      await open(page, { check: "unchecked", "draw-proof": "unavailable", lang })
      await says("Proof not verified. History unavailable", fact + reassurance)
      await open(page, { check: "unchecked", "draw-proof": "checking", lang })
      await says("Checking draw proof…", fact + reassurance)
      // The proof answers late, and the reassurance leaves with it.
      await send(page, { drawProof: "mismatch" })
      await says("Draw proof doesn’t match the purchase", fact)
      await expect(resultSheet(page).getByRole("alert")).toHaveText(proofCopy[lang].alert)
    })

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
      await expect(sheet.locator(".sheet-actions #result-draw-cost")).toHaveCount(1 - warnings)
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
      expect((await contact.boundingBox())!.height).toBeCloseTo(44, 2)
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
      await expect(sheet.locator(".sheet-actions #result-draw-cost")).toHaveCount(1)
      await expect(sheet.locator(".draw-checks")).not.toContainText("same block value")
      await sheet.getByRole("button", { name: focused }).focus()
      await send(page, { check: "mismatched" })
      await expect(sheet.getByRole("alert")).toHaveCount(1)
      await expect(sheet.locator(".sheet-actions #result-draw-cost")).toHaveCount(0)
      await expect(sheet.locator(".sheet-actions > a:only-child")).toBeVisible()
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
  expect(
    listed.some((params) => params.get("press") && params.get("purchase") === "unreadable"),
  ).toBe(true)
  for (const href of hrefs) {
    const response = await page.request.get(origin + href)
    expect(response.status(), href).toBe(200)
  }
})

const devnetCopy = {
  en: {
    title: "You weren’t charged for the draw",
    body: "Luster runs on Solana Devnet. If your wallet shows insufficient SOL, switch it to Devnet. If it has no Devnet option, sign in with email instead (this uses a separate account).",
  },
  ja: {
    title: "代金はかかっていません",
    body: "LusterはSolana Devnetで動いています。残高不足と出たら、ウォレットをDevnetに切り替えてください。切り替えられない場合は、メールでログインできます (別の口座になります)。",
  },
}

for (const [lang, copy] of Object.entries(devnetCopy))
  test(`the entire ${lang} Devnet toast leaves the draw button reachable`, async ({ browser }) => {
    for (const viewport of [...viewports.slice(0, 2), { width: 320, height: 568 }]) {
      const isMobile = viewport.width < 1024
      const context = await browser.newContext({ viewport, isMobile, hasTouch: isMobile })
      try {
        const page = await context.newPage()
        await open(page, { lang, purchase: "ready", wallet: "external" })
        const { action, button, toast, wallet } = panel(page)
        const draw = isMobile ? page.locator("#draw-bar").getByRole("button") : button
        if (isMobile)
          await page.evaluate(() =>
            scrollTo({ top: document.body.scrollHeight, behavior: "instant" }),
          )
        await draw.click()
        await wallet.getByRole("button", { name: "Cancel", exact: true }).click()
        await expect(wallet).toBeHidden()
        await expect(toast).toHaveCount(1)
        const notice = toast.getByRole("status")
        await expect(notice.getByText(copy.title, { exact: true })).toBeVisible()
        await expect(notice.getByText(copy.body, { exact: true })).toBeVisible()
        await expect(action.getByRole("status")).toBeEmpty()
        await expect(toast.getByRole("button")).toHaveCount(1)
        await expect(toast.getByRole("link")).toHaveCount(0)
        // Text fragments continue outside their element when a title or body is clipped.
        for (const text of [copy.title, copy.body])
          await expect
            .poll(() =>
              notice.getByText(text, { exact: true }).evaluate((element) => {
                const box = element.getBoundingClientRect()
                const range = document.createRange()
                range.selectNodeContents(element)
                return Array.from(range.getClientRects()).every(
                  (rect) =>
                    rect.left >= Math.max(0, box.left) - 1 &&
                    rect.right <= Math.min(innerWidth, box.right) + 1 &&
                    rect.top >= Math.max(0, box.top) - 1 &&
                    rect.bottom <= Math.min(innerHeight, box.bottom) + 1,
                )
              }),
            )
            .toBe(true)

        // The button must actually accept the pointer while the notice is present.
        await draw.click({ trial: true })
      } finally {
        await context.close()
      }
    }
  })

test("the simulated embedded wallet keeps its previous cancellation and error feedback", async ({
  page,
}) => {
  await open(page, { purchase: "ready", ending: "wallet-error" })
  const { action, button, wallet, toast } = panel(page)
  await button.click()
  await wallet.getByRole("button", { name: "Cancel", exact: true }).click()
  await expect(button).toHaveText("Draw now")
  await expect(action.getByRole("status")).toContainText("Signature cancelled. Nothing was sent.")
  await expect(toast).toHaveCount(0)
  await button.click()
  await wallet.getByRole("button", { name: "Approve once" }).click()
  await expect(toast.getByRole("alert")).toContainText("Can’t check now")
  await expect(toast).not.toContainText(devnetCopy.en.body)
})
