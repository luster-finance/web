import type { ReactNode } from "react"

import { LiveControls } from "./live-controls"
import { pages, type PagePath } from "./routes"

// Header, footer and the client entry shared by Market, Profile and the 404 page. Every slot the browser fills
// later (account button, prices, counts, lists) is rendered here or in the page at its final size, so nothing moves.
export function Site({ path, children }: { path: PagePath | null; children: ReactNode }) {
  return (
    <div id="app">
      <header className="site-header">
        <div className="bar">
          <a href="/" className="brand" aria-label="Luster home">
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
          <nav aria-label="Main">
            {Object.entries(pages).map(([href, page]) => (
              <a key={href} href={href} aria-current={path === href ? "page" : undefined}>
                {page.name}
              </a>
            ))}
          </nav>
          <span className="network" title="Every transaction uses Solana Devnet test tokens">
            <i aria-hidden="true" />
            Devnet
          </span>
          <div className="account">
            <span className="sk sk-pill" />
          </div>
        </div>
      </header>
      <main id="content" tabIndex={-1}>
        {children}
      </main>
      <footer>
        <p>
          Solana Devnet demo with fictional coins. Test tokens only: no real payment, no physical
          coins, no value.
        </p>
        <p>© Luster Finance</p>
      </footer>
      <LiveControls page={path ? pages[path].id : null} />
    </div>
  )
}
