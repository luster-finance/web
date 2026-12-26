import { appendFileSync } from "node:fs"

import { expect, test } from "@playwright/test"

const review = process.env.DESIGN_REVIEW_URL
const out = process.env.COMPARE_DIR
test.skip(!review, "Requires the separate read-only design-review Worker")

for (const lang of ["en", "ja", "zh-CN", "ko"])
  test(`menu focus after the deposit sheet in ${lang}`, async ({ context }) => {
    const bad: string[] = []
    for (let n = 0; n < 3; n++) {
      const page = await context.newPage()
      await page.addInitScript(() => {
        const log: unknown[] = []
        const name = (node: unknown) =>
          node instanceof Element ? `${node.tagName}.${node.className}` : String(node)
        const active = () => name(document.activeElement)
        const add = (what: string, more = {}) => {
          if ((window as any).watching)
            log.push({ t: Math.round(performance.now() * 10) / 10, what, active: active(), ...more })
        }
        Object.assign(window, { log })
        const focus = HTMLElement.prototype.focus
        let watched = 0
        const frame = () => {
          const panel = document.getElementById("site-menu-panel")!
          add("frame", {
            display: getComputedStyle(panel).display,
            motions: panel
              .getAnimations()
              .map((motion: any) => [
                motion.transitionProperty,
                motion.playState,
                motion.pending,
                motion.effect.getComputedTiming().progress,
              ]),
          })
          if (watched++ < 8) requestAnimationFrame(frame)
        }
        HTMLElement.prototype.focus = function (options) {
          focus.call(this, options)
          if (!(window as any).watching) return
          const row = this.matches("#site-menu-panel [role=menuitem]")
          add("focus " + name(this), { worked: document.activeElement === this })
          if (!row) return
          const panel = document.getElementById("site-menu-panel")!
          add("after", { display: getComputedStyle(panel).display, inert: panel.inert })
          if (!watched) requestAnimationFrame(frame)
        }
        for (const type of ["focusin", "focusout", "keydown", "transitioncancel", "transitionrun"])
          document.addEventListener(
            type,
            (event) =>
              add(type + " " + name(event.target), {
                property: (event as TransitionEvent).propertyName,
              }),
            true,
          )
      })
      await page.goto(new URL(`/?lang=${lang}&review=signed-in`, review).href, {
        waitUntil: "commit",
      })
      const trigger = page.locator(".account-trigger")
      await trigger.tap()
      await page
        .locator("#site-menu-panel")
        .evaluate((menu) => Promise.all(menu.getAnimations().map((motion) => motion.finished)))
      await page.locator("#menu-account button.menu-row").tap()
      const sheet = page.locator("dialog.sheet")
      await expect(sheet).toBeVisible()
      await page.keyboard.press("Escape")
      await expect(sheet).toBeHidden()
      await expect(trigger).toBeFocused()
      await trigger.focus()
      await page.evaluate(() => void ((window as any).watching = true))
      await page.keyboard.press("Enter")
      const copy = page.locator("#site-menu-panel .copy-button")
      const ok = await expect(copy)
        .toBeFocused({ timeout: 3000 })
        .then(() => true)
        .catch(() => false)
      // A focus that is taken away a frame later does not count.
      await page.waitForTimeout(300)
      const end = await page.evaluate(() => ({
        active: document.activeElement?.className,
        log: (window as any).log,
      }))
      const stays = end.active === "copy-button"
      const again = end.log.filter((entry: any) => entry.what.startsWith("focus ")).length > 1
      if (!ok || !stays) bad.push(end.active)
      if (out)
        appendFileSync(
          `${out}/out/diag.jsonl`,
          JSON.stringify({ review, lang, n, ok, stays, again, end }) + "\n",
        )
      await page.close()
    }
    expect(bad).toEqual([])
  })
