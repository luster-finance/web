import { expect, test } from "bun:test"

import { renderToStaticMarkup } from "react-dom/server"

import { ProfilePage } from "../src/profile-page"

test("Profile reserves controls for the resolving wallet and keeps its localized draw link usable", async () => {
  const html = renderToStaticMarkup(
    ProfilePage({
      display: { locale: "ja", currency: "JPY", rates: null, rateDate: null, linkedLocale: true },
      rentReturns: false,
    }),
  )
  let addSolDisabled: string | null | undefined
  let destination: string | null | undefined
  const checked = new HTMLRewriter()
    .on("#p-wallet .session-other button", {
      element(button) {
        addSolDisabled = button.getAttribute("aria-disabled")
      },
    })
    .on("#p-wallet .session-other a[data-free-draw]", {
      element(link) {
        destination = link.getAttribute("href")
      },
    })
    .transform(new Response(html))

  expect(await checked.text()).toContain("SOL を入れる")
  expect(addSolDisabled).toBe("true")
  expect(destination).toBe("/?lang=ja")
})
