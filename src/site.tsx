import type { ReactNode } from "react"

import { AnalyticsScreen } from "./analytics/screen"
import { labels } from "./i18n/labels"
import { requestDisplay } from "./i18n/server"
import { Switcher } from "./i18n/switcher"
import { LiveControls } from "./live-controls"
import { documentMotionScript, routeMotionCSS } from "./route-motion"
import { pages, pageFor, type PagePath } from "./routes"

// Header, footer and the client entry shared by Market, Profile and the 404 page. Every slot the browser fills
// later (account button, prices, counts, lists) is rendered here or in the page at its final size, so nothing moves.
export async function Site({ path, children }: { path: PagePath | null; children: ReactNode }) {
  const d = await requestDisplay()
  const hrefFor = (path: string) => (d.linkedLocale ? path + "?lang=" + d.locale : path)
  const { copy, attrs } = labels(d)
  return (
    <div id="app">
      {path && (
        <>
          <style href="luster-route-motion" precedence="default">
            {routeMotionCSS}
          </style>
          <script dangerouslySetInnerHTML={{ __html: documentMotionScript }} />
        </>
      )}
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
              <a
                key={href}
                href={hrefFor(href)}
                data-locale-path={href}
                aria-current={path === href ? "page" : undefined}
              >
                {copy(page.name)}
              </a>
            ))}
            <div id="menu-pref-slot" />
          </nav>
          <span
            className="network"
            {...attrs({ title: "Every transaction uses Solana Devnet test tokens" })}
          >
            <i aria-hidden="true" />
            Devnet
          </span>
          <Switcher initial={d} path={path} />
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
        <p>
          © Luster Finance <span aria-hidden="true">·</span>{" "}
          <a
            className="footer-privacy"
            target="_blank"
            rel="noopener noreferrer"
            {...attrs({ href: "https://luster.finance/privacy" })}
          >
            {copy("Privacy Policy")}
            <span className="sr-only"> {copy("(opens in a new tab)")}</span>
            <span aria-hidden="true"> ↗</span>
          </a>
        </p>
      </footer>
      <AnalyticsScreen
        screen={
          path === "/" || path === "/market" || path?.startsWith("/coins/")
            ? "market"
            : path === "/profile"
              ? "profile"
              : null
        }
      />
      <LiveControls page={path ? pageFor(path).id : null} />
    </div>
  )
}
