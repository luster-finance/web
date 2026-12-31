import type { Page } from "@playwright/test"

export async function installPausedClock(page: Page) {
  // Suspend timers before navigation, while the page is empty. Anchor the pause to a
  // test-owned time so browser scheduling cannot move an application timer ahead of it.
  const start = Date.now()
  await page.clock.install({ time: start - 600_000 })
  await page.clock.pauseAt(start)
}
