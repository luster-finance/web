import { expect, test, type Page } from "@playwright/test"
import { Keypair } from "@solana/web3.js"

import { injectWallet } from "./wallet"

// Phones use overlay scrollbars. Without mobile emulation, desktop Chromium on Linux keeps a 15px classic scrollbar
// gutter (html has scrollbar-gutter: stable), so the header would be measured 15px narrower than any phone renders it.
test.use({ isMobile: true, hasTouch: true })

// Mobile nav pills are wide (at least twice their height) with even room around the label, and the header row
// stays inside its gutters. Japanese labels are too long for the 14px minimum on a phone, so only evenness is checked.
async function expectHeader(page: Page, minimum: number) {
  const { links, controls, overflow } = await page.locator(".site-header .bar").evaluate((bar) => {
    const edge = bar.getBoundingClientRect()
    const round = (n: number) => Math.round(n * 10) / 10
    const textNodes = function* (root: Node) {
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      for (let node = walk.nextNode(); node; node = walk.nextNode())
        if (node.textContent?.trim()) yield node
    }
    const links = [...bar.querySelectorAll<HTMLElement>("nav a")].map((a) => {
      const box = a.getBoundingClientRect()
      const range = document.createRange()
      range.selectNodeContents(a)
      const text = range.getBoundingClientRect()
      return {
        label: a.textContent,
        left: round(text.left - box.left),
        right: round(box.right - text.right),
        ratio: round(box.width / box.height),
        // One rect per line box of the label's own text, so a wrapped label counts two lines.
        lines: new Set(
          [...textNodes(a)].flatMap((node) => {
            const line = document.createRange()
            line.selectNodeContents(node)
            return [...line.getClientRects()].map((r) => Math.round(r.top))
          }),
        ).size,
      }
    })
    const controls = [...bar.querySelectorAll<HTMLElement>("a, button")]
      .filter((el) => el.offsetParent)
      .map((el) => {
        const box = el.getBoundingClientRect()
        return {
          label: el.textContent,
          inside: box.left >= edge.left - 0.5 && box.right <= edge.right + 0.5,
        }
      })
    return {
      links,
      controls,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    }
  })
  expect(links).toHaveLength(2)
  for (const link of links) {
    const at = JSON.stringify(link)
    expect(link.left, at).toBeGreaterThanOrEqual(minimum)
    expect(link.right, at).toBeGreaterThanOrEqual(minimum)
    expect(Math.abs(link.left - link.right), at).toBeLessThanOrEqual(1)
    expect(link.ratio, at).toBeGreaterThanOrEqual(2)
    expect(link.lines, at).toBe(1)
  }
  for (const control of controls) expect(control.inside, JSON.stringify(control)).toBe(true)
  expect(overflow).toBeLessThanOrEqual(0)
}

for (const width of [360, 390])
  for (const locale of ["en", "ja", "zh-CN", "ko"])
    test(`mobile header nav pills are wide and fit at ${width}px in ${locale}`, async ({
      page,
    }) => {
      await injectWallet(page, Keypair.generate(), {
        beforeSign: () => {
          throw new Error("Signing is outside this test")
        },
      })
      await page.setViewportSize({ width, height: 800 })
      await page.goto(`/?lang=${locale}&signer=injected`)
      await page.evaluate(() => document.fonts.ready)
      const signIn = page.locator(".account button")
      await expect(signIn).toBeVisible()
      await expectHeader(page, locale === "ja" ? 0 : 14)

      await signIn.click()
      await expect(page.locator(".account a")).toBeVisible()
      await expectHeader(page, locale === "ja" ? 0 : 14)
    })
