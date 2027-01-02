import { Fragment, type ReactNode } from "react"

import { labels } from "./i18n/labels"
import type { Display } from "./i18n/server"
import { MenuIcon } from "./menu-icon"

type PublicSiteLink = {
  label: string
  href: `https://${string}` | `mailto:${string}`
  /** Shown in the menu only. */
  icon?: ReactNode
}

// Both surfaces use this list.
export const publicSiteLinks: readonly PublicSiteLink[] = [
  { label: "Terms", href: "https://luster.finance/terms" },
  { label: "Privacy", href: "https://luster.finance/privacy" },
]

/** The menu's own links, above the public ones. i18n/messages.ts gives an address its Japanese page. */
export const guideLinks: readonly PublicSiteLink[] = [
  {
    label: "Docs",
    href: "https://docs.luster.finance",
    icon: (
      <MenuIcon d="M12 5v16M20 19a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2h-4a5 5 0 0 0-4 2 5 5 0 0 0-4-2H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4a5 5 0 0 1 4 2 5 5 0 0 1 4-2z" />
    ),
  },
  {
    label: "About Luster",
    href: "https://luster.finance",
    icon: (
      <img
        src="/brand/mark-ink.svg"
        crossOrigin="anonymous"
        className="menu-mark"
        alt=""
        width="24"
        height="24"
      />
    ),
  },
  {
    label: "X",
    href: "https://x.com/luster_finance",
    icon: (
      <MenuIcon
        className="menu-x"
        d="M18.9 2H22l-7.4 8.5L23.3 22h-6.8l-5.4-7.1L4.9 22H1.7l8-9.2L.7 2h7l4.9 6.5L18.9 2zM17.6 20h1.7L6.8 3.9H5z"
      />
    ),
  },
  {
    label: "Contact",
    href: "mailto:support@luster.finance",
    icon: (
      <MenuIcon d="M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Zm-2 2 10 7 10-7" />
    ),
  },
]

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
      {links.map(({ label, href, icon }) => {
        // A mail link opens the visitor's mail app, not a page.
        const page = !href.startsWith("mailto:")
        const link = (
          <a
            {...attrs({ href })}
            {...(page && { target: "_blank", rel: "noopener noreferrer" })}
            {...(menu && { className: "menu-row", role: "menuitem", tabIndex: -1 })}
          >
            {menu && icon}
            {copy(label)}
            {page && (
              <>
                <span className="sr-only"> {copy("(opens in a new tab)")}</span>
                <span className="link-arrow" aria-hidden="true">
                  {" ↗"}
                </span>
              </>
            )}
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
