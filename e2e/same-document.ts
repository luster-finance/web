import type { Page } from "@playwright/test"

// Marks the current document and returns a check that it is still the one in the page. A reload starts a document
// without the mark. performance.timeOrigin cannot tell: WebKit rounds it differently from one read to the next.
export async function markDocument(page: Page) {
  const mark = crypto.randomUUID()
  await page.evaluate((value) => Object.assign(window, { documentMark: value }), mark)
  return async () =>
    (await page.evaluate(() => (window as { documentMark?: string }).documentMark)) === mark
}
