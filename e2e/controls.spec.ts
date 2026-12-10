import { expect, test } from "@playwright/test"

// DESIGN.md: 操作要素はピル型。The built CSS must draw every select as a pill with our chevron:
// tests/style.test.ts reads the source, this reads what Chromium computes from the build.
// The select is the same markup as the wallet picker in src/live-paid.ts, which only appears
// with two or more wallets, so it is added to Market here instead of a route.
test("selects compute to a pill with the chevron clear of the text", async ({ page }) => {
  await page.goto("/")
  await page.locator(".account button").waitFor()
  await page
    .locator("body")
    .evaluate((main) =>
      main.insertAdjacentHTML(
        "afterbegin",
        `<div class="controls" id="select-probe"><select aria-label="Wallet to use"><option>Phantom</option><option>Solflare</option></select></div>`,
      ),
    )
  const style = await page.locator("#select-probe select").evaluate((select) => {
    const computed = getComputedStyle(select)
    return {
      appearance: computed.appearance,
      height: parseFloat(computed.height),
      radius: parseFloat(computed.borderTopLeftRadius),
      radii: [
        computed.borderTopLeftRadius,
        computed.borderTopRightRadius,
        computed.borderBottomRightRadius,
        computed.borderBottomLeftRadius,
      ],
      image: computed.backgroundImage,
      repeat: computed.backgroundRepeat,
      x: computed.backgroundPositionX,
      size: computed.backgroundSize,
      padding: [computed.paddingLeft, computed.paddingRight],
      overflow: computed.textOverflow,
    }
  })
  expect(style.appearance, "appearance: none drops the browser arrow").toBe("none")
  expect(style.radius, "border-radius is at least half the height").toBeGreaterThanOrEqual(
    style.height / 2,
  )
  expect(new Set(style.radii).size, "all four corners match").toBe(1)
  expect(style.image, "the chevron is a background image").toMatch(/^url\("data:image\/svg\+xml,/)
  expect([style.repeat, style.x, style.size]).toEqual([
    "no-repeat",
    "calc(100% - 20px)",
    "16px 16px",
  ])
  expect(style.padding, "22px left, 48px right keeps the text clear of the chevron").toEqual([
    "22px",
    "48px",
  ])
  expect(style.overflow).toBe("ellipsis")
})
