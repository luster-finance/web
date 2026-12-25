import { expect, test } from "bun:test"

import { renderToStaticMarkup } from "react-dom/server"

import { publicSiteLinks, SiteLinks } from "../src/site-links"

const display = { locale: "ja", currency: "JPY", rates: null, rateDate: null } as const

// @ts-expect-error Public links require HTTPS.
void ("http://example.test" satisfies (typeof publicSiteLinks)[number]["href"])

test("an empty public link list adds no footer links or menu divider", () => {
  for (const placement of ["footer", "menu"] as const)
    expect(
      renderToStaticMarkup(
        <SiteLinks links={publicSiteLinks} display={display} placement={placement} />,
      ),
    ).toBe("")
})

test("published links expose the same destinations and new-tab announcement in both places", async () => {
  const published = [
    { label: "Test document", href: "https://example.test/document" },
    { label: "Test resources", href: "https://example.test/resources" },
  ] as const
  for (const placement of ["footer", "menu"] as const) {
    const html = renderToStaticMarkup(
      <SiteLinks links={published} display={display} placement={placement} />,
    )
    const elements: (string | (string | null)[])[] = []
    const rendered = new HTMLRewriter()
      .on("hr", { element: () => void elements.push("divider") })
      .on("a", {
        element(link) {
          elements.push([
            link.getAttribute("href"),
            link.getAttribute("target"),
            link.getAttribute("rel"),
            link.getAttribute("role"),
          ])
        },
      })
      .on("a .sr-only", {
        text(text) {
          if (text.text.trim()) elements.push(text.text)
        },
      })
      .transform(new Response(html))
    await rendered.text()
    expect(elements).toEqual([
      ...(placement === "menu" ? ["divider"] : []),
      [
        "https://example.test/document",
        "_blank",
        "noopener noreferrer",
        placement === "menu" ? "menuitem" : null,
      ],
      "（新しいタブで開く）",
      [
        "https://example.test/resources",
        "_blank",
        "noopener noreferrer",
        placement === "menu" ? "menuitem" : null,
      ],
      "（新しいタブで開く）",
    ])
  }
})
