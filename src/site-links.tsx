import { Fragment } from "react"

import { labels } from "./i18n/labels"
import type { Display } from "./i18n/server"

type PublicSiteLink = { label: string; href: `https://${string}` }

// Add a link here once its destination is published. Both surfaces use this list.
export const publicSiteLinks: readonly PublicSiteLink[] = []

export function SiteLinks({
  display,
  links,
  placement,
}: {
  display: Display
  links: readonly PublicSiteLink[]
  placement: "menu" | "footer"
}) {
  if (!links.length) return null
  const { copy, attrs } = labels(display)
  const menu = placement === "menu"
  return (
    <>
      {menu && <hr />}
      {links.map(({ label, href }) => {
        const link = (
          <a
            {...attrs({ href })}
            target="_blank"
            rel="noopener noreferrer"
            role={menu ? "menuitem" : undefined}
            tabIndex={menu ? -1 : undefined}
          >
            {copy(label)}
            <span className="sr-only"> {copy("(opens in a new tab)")}</span>
            <span className="link-arrow" aria-hidden="true">
              {" ↗"}
            </span>
          </a>
        )
        return menu ? (
          <Fragment key={href}>{link}</Fragment>
        ) : (
          <span className="footer-site-link" key={href}>
            <span aria-hidden="true"> · </span>
            {link}
          </span>
        )
      })}
    </>
  )
}
