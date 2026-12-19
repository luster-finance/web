"use client"
import { usePathname } from "next/navigation"
import { useEffect, type ReactNode } from "react"
import { flushSync } from "react-dom"
import { createRoot } from "react-dom/client"

import { OPENING } from "./coin-grid"
import { display as currentDisplay } from "./i18n/browser"
import { whenIdle } from "./idle"
import { MarketCatalog } from "./market-catalog"
import { MarketPage } from "./market-page"
import { usePressedMenu, type MenuPath } from "./menu-press"
import { ProfilePage } from "./profile-page"
import { asPagePath, pages } from "./routes"

// Enough cards to fill the first window at either width.
const openingCards = () => (matchMedia("(max-width: 639px)").matches ? 6 : OPENING)

// The main region. From the press until the router commits, it shows the pressed page's opening screen,
// rendered from the same components as the Worker, so the swap moves nothing.
export function PageFrame({
  ticket,
  drawBar,
  children,
}: {
  ticket: number | null
  drawBar: ReactNode
  children: ReactNode
}) {
  const path = asPagePath(usePathname() ?? "")
  const pressed = usePressedMenu()
  const pending = pressed === path ? null : pressed
  useEffect(() => rehearse(ticket), [ticket])
  return (
    <>
      <main id="content" tabIndex={-1} data-pending={pending ?? undefined}>
        {children}
        {pending && <OpeningScreen path={pending} ticket={ticket} />}
      </main>
      <div className="draw-bar-motion">{(path === "/" || pending === "/") && drawBar}</div>
    </>
  )
}

function OpeningScreen({ path, ticket }: { path: MenuPath; ticket: number | null }) {
  const display = {
    ...currentDisplay(),
    rateDate: null,
    linkedLocale: new URLSearchParams(location.search).has("lang"),
  }
  const first = openingCards()
  return (
    <div data-route-skeleton={path}>
      {path === "/" ? (
        <MarketPage display={display} ticket={ticket} first={first} />
      ) : path === "/market" ? (
        <MarketCatalog display={display} first={first} />
      ) : (
        <ProfilePage display={display} />
      )}
    </div>
  )
}

// The first press runs this code, its styles and its text for the first time, which costs a slow phone a few
// frames. Lay each screen out once in idle time and remove it in the same task, so nothing else finds it.
function rehearse(ticket: number | null) {
  const left = Object.keys(pages) as MenuPath[]
  const next = () => {
    const path = left.pop()
    if (!path) return
    // A form gives these radio buttons their own groups. Otherwise they uncheck the ones on the page.
    const stage = document.createElement("form")
    stage.className = "rehearsal"
    const root = createRoot(stage)
    flushSync(() => root.render(<OpeningScreen path={path} ticket={ticket} />))
    document.getElementById("content")?.append(stage)
    stage.getBoundingClientRect()
    stage.remove()
    root.unmount()
    cancel = whenIdle(next)
  }
  let cancel = whenIdle(next)
  return () => cancel()
}
