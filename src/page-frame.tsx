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
import { holdOpening, useHeldOpening, usePressedMenu, type MenuPath } from "./menu-press"
import { ProfilePage } from "./profile-page"
import { asPagePath, pages } from "./routes"

// Enough cards to fill the first window at either width.
const openingCards = () => (matchMedia("(max-width: 639px)").matches ? 6 : OPENING)

// The main region. From the press until the router commits, it shows the pressed page's opening screen,
// rendered from the same components as the Worker, so the swap moves nothing. While Draw now on that screen is held
// down, the swap waits for the release.
export function PageFrame({ drawBar, children }: { drawBar: ReactNode; children: ReactNode }) {
  const path = asPagePath(usePathname() ?? "")
  const pressed = usePressedMenu()
  const pending = pressed === path ? null : pressed
  const held = useHeldOpening()
  const opening = pending ?? (held.active && path === "/profile" ? path : null)
  useEffect(rehearse, [])
  return (
    <>
      <main id="content" tabIndex={-1} data-pending={opening ?? undefined}>
        {children}
        {opening && <OpeningScreen key={held.revision} path={opening} />}
      </main>
      <div className="draw-bar-motion">{(path === "/" || pending === "/") && drawBar}</div>
    </>
  )
}

function OpeningScreen({ path }: { path: MenuPath }) {
  const display = {
    ...currentDisplay(),
    rateDate: null,
    linkedLocale: new URLSearchParams(location.search).has("lang"),
  }
  const first = openingCards()
  const rentReturns = !!document.documentElement.dataset.rentReturns
  // Give Profile's tabs their own radio group while the committed Profile is also mounted.
  const Frame = path === "/profile" ? "form" : "div"
  return (
    <Frame
      data-route-skeleton={path}
      onPointerDown={
        path === "/profile" ? ({ nativeEvent }) => holdOpening(nativeEvent) : undefined
      }
    >
      {path === "/" ? (
        <MarketPage display={display} first={first} rentReturns={rentReturns} />
      ) : path === "/market" ? (
        <MarketCatalog display={display} first={first} rentReturns={rentReturns} />
      ) : (
        <ProfilePage display={display} rentReturns={rentReturns} />
      )}
    </Frame>
  )
}

// The first press runs this code, its styles and its text for the first time, which costs a slow phone a few
// frames. Lay each screen out once in idle time and remove it in the same task, so nothing else finds it.
function rehearse() {
  const left = Object.keys(pages) as MenuPath[]
  const next = () => {
    const path = left.pop()
    if (!path) return
    // Profile already isolates its tabs; the two other rehearsals also have radio controls.
    const stage = document.createElement(path === "/profile" ? "div" : "form")
    stage.className = "rehearsal"
    const root = createRoot(stage)
    flushSync(() => root.render(<OpeningScreen path={path} />))
    document.getElementById("content")?.append(stage)
    stage.getBoundingClientRect()
    stage.remove()
    root.unmount()
    cancel = whenIdle(next)
  }
  let cancel = whenIdle(next)
  return () => cancel()
}
