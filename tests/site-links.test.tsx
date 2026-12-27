import { expect, test } from "bun:test"

import { renderToStaticMarkup } from "react-dom/server"

import { publicSiteLinks, SiteLinks } from "../src/site-links"

const display = { locale: "ja", currency: "JPY", rates: null, rateDate: null } as const

// @ts-expect-error Public links require HTTPS or a mail address.
void ("http://example.test" satisfies (typeof publicSiteLinks)[number]["href"])

test("an empty public link list adds nothing to the footer or the menu", () => {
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

test("a mail link opens no tab and announces none in either place", async () => {
  const published = [{ label: "Test mail", href: "mailto:mail@example.test" }] as const
  for (const placement of ["footer", "menu"] as const) {
    const html = renderToStaticMarkup(
      <SiteLinks links={published} display={display} placement={placement} />,
    )
    const links: (string | null)[][] = []
    let words = ""
    const rendered = new HTMLRewriter()
      .on("a", {
        element(link) {
          links.push([
            link.getAttribute("href"),
            link.getAttribute("target"),
            link.getAttribute("rel"),
            link.getAttribute("role"),
          ])
        },
        // Also the words of the elements inside: the arrow and the announcement.
        text(text) {
          words += text.text
        },
      })
      .transform(new Response(html))
    await rendered.text()
    expect(links).toEqual([
      ["mailto:mail@example.test", null, null, placement === "menu" ? "menuitem" : null],
    ])
    expect(words).toBe("Test mail")
  }
})
