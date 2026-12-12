import type { ReactNode } from "react"

import { AnalyticsScreen } from "./analytics/screen"
import { labels } from "./i18n/labels"
import { requestDisplay } from "./i18n/server"
import { Switcher } from "./i18n/switcher"
import { LiveControls, ShellControls, SiteNavLink } from "./live-controls"
import { documentMotionScript, routeMotionCSS } from "./route-motion"
import { pages, pageFor, type PagePath } from "./routes"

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
      <script dangerouslySetInnerHTML={{ __html: documentMotionScript }} />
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
          <button
            id="menu-toggle"
            className="menu-toggle"
            type="button"
            aria-expanded="false"
            aria-controls="main-navigation"
            {...attrs({ "aria-label": "Menu" })}
          >
            <i />
            <i />
            <i />
          </button>
          <nav id="main-navigation" {...attrs({ "aria-label": "Main" })}>
            {Object.entries(pages).map(([href, page]) => (
              <SiteNavLink key={href} href={hrefFor(href)} path={href}>
                {copy(page.name)}
              </SiteNavLink>
            ))}
            <div id="menu-pref-slot" />
            <div id="menu-account-slot" />
          </nav>
          <span
            className="network"
            {...attrs({ title: "Every transaction uses Solana Devnet test tokens" })}
          >
            <i aria-hidden="true" />
            Devnet
          </span>
          <Switcher initial={d} />
          <div className="account" {...attrs({ "data-sign-in-label": "Sign in" })}>
            <span className="sk sk-pill" />
          </div>
        </div>
      </header>
      <main id="content" tabIndex={-1}>
        {children}
      </main>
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
