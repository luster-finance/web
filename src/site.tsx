import type { ReactNode } from "react"

import { AnalyticsScreen } from "./analytics/screen"
import { requestRentReturn } from "./gacha/rent-return.server"
import { labels } from "./i18n/labels"
import { requestDisplay } from "./i18n/server"
import { SiteMenu } from "./i18n/switcher"
import { LiveControls, ShellControls, SiteNavLink } from "./live-controls"
import { DrawBar } from "./market-page"
import { PageFrame } from "./page-frame"
import { pages, pageFor, type PagePath } from "./routes"
import { guideLinks, publicSiteLinks, SiteLinks } from "./site-links"

const navIcons = {
  "/": (
    <>
      <path d="M5.5 8.5a6.5 6.5 0 1 0 13 0a6.5 6.5 0 1 0-13 0ZM7.6 14.2 6 21.5h12l-1.6-7.3M10 21.5v-2a2 2 0 0 1 4 0v2" />
      <g fill="currentColor" stroke="none">
        <circle cx="9.6" cy="10" r="1.15" />
        <circle cx="13" cy="11" r="1.15" />
        <circle cx="13.6" cy="7.4" r="1.15" />
      </g>
    </>
  ),
  "/market": <path d="M5 8h14l1 13H4ZM8.5 11V7a3.5 3.5 0 0 1 7 0v4" />,
  "/profile": (
    <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2m12-13a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z" />
  ),
} satisfies Partial<Record<PagePath, ReactNode>>

// Header, footer and the client entry shared by Market, Profile and the 404 page. Every slot the browser fills
// later (account button, prices, counts, lists) is rendered here or in the page at its final size, so nothing moves.
export async function Site({ children }: { children: ReactNode }) {
  const d = await requestDisplay()
  const hrefFor = (path: string) => (d.linkedLocale ? path + "?lang=" + d.locale : path)
  const { copy, attrs } = labels(d)
  return (
    <div id="app">
      <header className="site-header">
        <div className="bar">
          <a
            href={hrefFor("/")}
            data-locale-path="/"
            className="brand"
            {...attrs({ "aria-label": "Luster home" })}
          >
            <img
              src="/brand/lockup-ink.svg"
              alt="Luster"
              width="116"
              height="26"
              className="lockup"
            />
            <img
              src="/brand/mark-ink.svg"
              crossOrigin="anonymous"
              alt=""
              width="28"
              height="28"
              className="mark"
              aria-hidden="true"
            />
          </a>
          <nav id="main-navigation" {...attrs({ "aria-label": "Main" })}>
            {(Object.keys(pages) as (keyof typeof pages)[]).map((href) => (
              <SiteNavLink key={href} href={hrefFor(href)} path={href}>
                <span className="tab-icon" aria-hidden="true">
                  <svg
                    viewBox="0 0 24 24"
                    width="28"
                    height="28"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.286"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    {navIcons[href]}
                  </svg>
                </span>
                {copy(pages[href].name)}
              </SiteNavLink>
            ))}
          </nav>
          <SiteMenu
            initial={d}
            account={
              <div className="account" aria-busy="true">
                <span className="sk sk-pill" aria-hidden="true" />
              </div>
            }
          >
            <SiteLinks display={d} links={[...guideLinks, ...publicSiteLinks]} placement="menu" />
          </SiteMenu>
        </div>
      </header>
      <PageFrame drawBar={<DrawBar display={d} rentReturns={await requestRentReturn()} />}>
        {import.meta.env.MODE === "design-review" && (
          <a className="review-note" href="/design-review">
            Design review · Simulated · 状態一覧
          </a>
        )}
        {children}
      </PageFrame>
      <footer>
        <div>
          <p>
            {copy(
              "Solana Devnet demo with fictional coins. Test tokens only: no real payment, no physical coins, no value.",
            )}
          </p>
        </div>
        <p>
          © Luster Finance
          <SiteLinks display={d} links={publicSiteLinks} placement="footer" />
        </p>
      </footer>
      <div id="privy-root" />
      <div id="operation-notices" />
      <ShellControls />
    </div>
  )
}

export async function Screen({ path, children }: { path: PagePath | null; children: ReactNode }) {
  const display = await requestDisplay()
  return (
    <>
      {children}
      <AnalyticsScreen
        screen={path === "/profile" ? "profile" : path ? "market" : null}
        path={path}
      />
      <LiveControls path={path} display={display} page={path ? pageFor(path).id : null} />
    </>
  )
}
