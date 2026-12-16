import { env } from "cloudflare:workers"
import type { ReactNode } from "react"

import { ticketPriceJpy } from "../worker/quote"
import { AnalyticsScreen } from "./analytics/screen"
import { labels } from "./i18n/labels"
import { requestDisplay } from "./i18n/server"
import { Switcher } from "./i18n/switcher"
import { LiveControls, ShellControls, SiteNavLink } from "./live-controls"
import { PageFrame } from "./page-frame"
import { routeMotionCSS } from "./route-motion"
import { pages, pageFor, type PagePath } from "./routes"

const navIcons = {
  "/": "M12 22v-7m7-3v6.5a1 1 0 0 1-.5.9l-6 3a1 1 0 0 1-1 0l-6-3a1 1 0 0 1-.5-.9V12m7-9L4 7.5l8 4.5 8-4.5L12 3ZM4 7.5l-3 4 8 4.5 3-4 3 4 8-4.5-3-4",
  "/market":
    "M3 9l2-5h14l2 5v2a3 3 0 0 1-5 2 3 3 0 0 1-4 0 3 3 0 0 1-4 0 3 3 0 0 1-5-2V9Zm1 5v6h16v-6m-11 6v-5h6v5M3 9h18",
  "/profile": "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2m12-13a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z",
} satisfies Partial<Record<PagePath, string>>

export function ticketPrice() {
  try {
    return ticketPriceJpy(env)
  } catch {
    return null // Pay config explains an invalid ticket.
  }
}

// Header, footer and the client entry shared by Market, Profile and the 404 page. Every slot the browser fills
// later (account button, prices, counts, lists) is rendered here or in the page at its final size, so nothing moves.
export async function Site({ children }: { children: ReactNode }) {
  const d = await requestDisplay()
  const hrefFor = (path: string) => (d.linkedLocale ? path + "?lang=" + d.locale : path)
  const { copy, attrs } = labels(d)
  return (
    <div id="app">
      <style href="luster-route-motion" precedence="default">
        {routeMotionCSS}
      </style>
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
                    width="22"
                    height="22"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d={navIcons[href]} />
                  </svg>
                </span>
                {copy(pages[href].name)}
              </SiteNavLink>
            ))}
          </nav>
          <div className="header-controls">
            <span
              className="network"
              {...attrs({ title: "Every transaction uses Solana Devnet test tokens" })}
            >
              <i aria-hidden="true" />
              Devnet
            </span>
            <Switcher initial={d} />
            <button
              id="header-deposit"
              className="wallet-trigger"
              type="button"
              disabled
              {...attrs({ "aria-label": "Add SOL" })}
            >
              <svg
                viewBox="0 0 24 24"
                width="18"
                height="18"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M20 8V6a2 2 0 0 0-2-2H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v3h-4a2 2 0 0 0 0 4h4v3a1 1 0 0 1-1 1H5a2 2 0 0 1-2-2V6m18 6v4" />
              </svg>
            </button>
            <div className="account" aria-busy="true">
              <span className="sk sk-pill" aria-hidden="true" />
            </div>
            <button
              id="menu-toggle"
              className="menu-toggle"
              type="button"
              aria-expanded="false"
              aria-controls="header-menu"
              {...attrs({ "aria-label": "Menu" })}
            >
              <i />
              <i />
              <i />
            </button>
            <div id="header-menu">
              <div id="menu-pref-slot" />
              <div id="menu-account-slot" />
            </div>
          </div>
        </div>
      </header>
      <PageFrame ticket={ticketPrice()}>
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
        <p>© Luster Finance</p>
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
