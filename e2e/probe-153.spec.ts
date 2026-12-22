import { expect, test } from "@playwright/test"

// Records every frame of the Account sheet's exit with the clocks that could explain its position.
test("probe 153", async ({ page, browserName }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await page.goto(new URL("/?review=signed-in&lang=en", process.env.DESIGN_REVIEW_URL).href)
  const panel = page.getByRole("dialog", { name: "Account", exact: true })
  await page.getByRole("button", { name: "Account", exact: true }).tap()
  await expect(panel).toBeVisible()
  await panel.evaluate((element) =>
    Promise.all(element.getAnimations().map((animation) => animation.finished)),
  )
  const close = panel.getByRole("button", { name: "Close", exact: true })
  const capture = await close.evaluateHandle((control) => {
    const dialog = control.closest("dialog")!
    const height = dialog.getBoundingClientRect().height
    return {
      frames: new Promise<number[][]>((resolve) => {
        control.addEventListener(
          "click",
          () => {
            const started = performance.now()
            const frames: number[][] = []
            const sample = (stamp: number) => {
              const now = performance.now() - started
              const style = dialog.open ? getComputedStyle(dialog) : null
              const offset =
                !style || style.transform === "none"
                  ? 0
                  : new DOMMatrixReadOnly(style.transform).m42
              const motion = dialog
                .getAnimations()
                .find(
                  (item) =>
                    item instanceof CSSTransition && item.transitionProperty === "transform",
                )
              frames.push([
                now,
                stamp - started,
                Number(document.timeline.currentTime) - started,
                motion?.startTime == null ? -1 : Number(motion.startTime) - started,
                motion?.currentTime == null ? -1 : Number(motion.currentTime),
                dialog.open ? offset / height : -1,
                style ? Number(style.opacity) : -1,
              ])
              if (now >= 450) resolve(frames)
              else requestAnimationFrame(sample)
            }
            requestAnimationFrame(sample)
          },
          { once: true },
        )
      }),
    }
  })
  await close.tap()
  const frames = await capture.evaluate(({ frames }) => frames)
  console.log(
    "PROBE",
    browserName,
    JSON.stringify(frames.map((frame) => frame.map((value) => Math.round(value * 1000) / 1000))),
  )
})
