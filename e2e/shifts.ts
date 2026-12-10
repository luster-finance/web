import { expect, type Page } from "@playwright/test"

// Layout shifts while a page loads on a slow phone-class connection and CPU. Shifts caused by input are excluded,
// as in Core Web Vitals.
export async function loadShifts(
  page: Page,
  path: string,
  viewport: { width: number; height: number },
  ready?: () => Promise<void>,
) {
  await page.setViewportSize(viewport)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("Network.enable")
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 150,
    downloadThroughput: (1.6 * 1024 * 1024) / 8,
    uploadThroughput: (750 * 1024) / 8,
  })
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 })
  await page.addInitScript(() => {
    const shifts: { value: number; sources: string[] }[] = []
    Object.assign(window, { __shifts: shifts })
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const shift = entry as PerformanceEntry & {
          value: number
          hadRecentInput: boolean
          sources?: { node?: Node | null }[]
        }
        if (!shift.hadRecentInput)
          shifts.push({
            value: shift.value,
            sources: (shift.sources ?? []).map((s) =>
              s.node instanceof Element
                ? `${s.node.tagName.toLowerCase()}#${s.node.id}.${s.node.className}`
                : String(s.node?.nodeName),
            ),
          })
      }
    }).observe({ type: "layout-shift", buffered: true })
  })
  await page.goto(path, { waitUntil: "networkidle" })
  // The session, the index and recent pulls have answered once these placeholders are gone.
  await expect(page.locator("main .sk, dialog .sk")).toHaveCount(0)
  await ready?.()
  await page.waitForTimeout(1500)
  const shifts = await page.evaluate(
    () => (window as unknown as { __shifts: { value: number; sources: string[] }[] }).__shifts,
  )
  await cdp.detach()
  return shifts
}
