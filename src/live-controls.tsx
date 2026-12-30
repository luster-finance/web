"use client"
import { usePathname, useRouter } from "next/navigation"
import { type ReactNode, useEffect, useLayoutEffect } from "react"

import { mountShellControls, mountWalletControls } from "#wallet-controls"

import { openingImages } from "./coin-grid"
import { documentPrefetchMayStart, prefetchResumedEvent } from "./document-prefetch-departure"
import { revealCoinPhoto } from "./edition/coin-photo"
import { discardLinkedDraw, drawTab, routeLinkedDraw } from "./edition/draw-intent"
import { updateDisplay } from "./i18n/browser"
import type { Display } from "./i18n/server"
import { pageStarted, whenIdle } from "./idle"
import {
  cancelOpening,
  menuPathOf,
  openingNavigation,
  pressedMenu,
  pressMenu,
  usePressedMenu,
} from "./menu-press"
import { routeMenuPresses } from "./menu-press-entry"
import { fadeMenuPress, routeArrived, stopRouteMotion } from "./route-motion"
import { asPagePath, type PageId, type PagePath } from "./routes"

export function SiteNavLink({
  href,
  path,
  children,
}: {
  href: string
  path: string
  children: ReactNode
}) {
  const committed = asPagePath(usePathname() ?? "")
  const current = usePressedMenu() ?? committed
  return (
    <a
      href={href}
      data-locale-path={path}
      aria-current={
        current === path || (path === "/market" && current?.startsWith("/coins/"))
          ? "page"
          : undefined
      }
    >
      {children}
    </a>
  )
}

export function ShellControls() {
  const router = useRouter()
  useEffect(mountShellControls, [])
  useEffect(() => {
    // A burst of presses lasts until a page commits. `from` is where the visitor left; `started` says whether a
    // press of the burst has reached the router.
    let from: number | null = null
    let started = false
    const tab = drawTab()
    const clearDrawNavigation = () => delete tab.drawLinkNavigation
    const committed = () => {
      from = null
      started = false
      retryWarm()
    }
    // React draws the pressed page's opening screen at the end of the click and renders the router's page in
    // slices after it, so the opening screen still reaches the next frame. The router's first navigation runs its
    // code for the first time and would hold that frame back, so it starts after the frame; a later press or a
    // return cancels it.
    let routerWarm = false
    let deferred: { cancel: () => void } | null = null
    const cancelDeferred = () => {
      deferred?.cancel()
      deferred = null
    }
    const go = (target: string, scroll: number) => {
      cancelDeferred()
      const push = () => {
        deferred = null
        started = true
        // The press already moved to the top. Vinext's own scroll check would lay the whole new page out inside
        // the commit, before the frame can show it.
        router.push(target, { scroll: false })
        routerWarm = true
        // Vinext 1.4.4 records the scroll position in push, after the page moved to the top. Its entry for the
        // page being left is still current here, so give it back the position the visitor left from.
        history.replaceState({ ...history.state, __vinext_scrollY: scroll }, "")
      }
      if (routerWarm) return push()
      let timer: ReturnType<typeof setTimeout> | undefined
      const frame = requestAnimationFrame(() => {
        timer = setTimeout(push)
      })
      deferred = {
        cancel: () => {
          cancelAnimationFrame(frame)
          clearTimeout(timer)
        },
      }
    }
    const navigate = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        !(event.target instanceof Element)
      )
        return
      const link = event.target.closest<HTMLAnchorElement>("a[href]")
      if (
        !link ||
        link.target ||
        link.hasAttribute("download") ||
        link.relList.contains("external")
      )
        return
      const to = new URL(link.href)
      const path = asPagePath(to.pathname)
      if (to.origin !== location.origin || !path) return
      openingNavigation(path)
      const here = to.pathname === location.pathname && to.search === location.search
      const opening = pressedMenu()
      // Draw now on a menu opening screen over Gacha goes back to the Gacha already on screen.
      const drawsHere =
        (opening === "/profile" || (opening === "/market" && !!drawTab().linkedDraw?.account)) &&
        location.pathname === "/" &&
        to.pathname === "/" &&
        link.hasAttribute("data-free-draw") &&
        !!link.closest(`[data-route-skeleton="${opening}"]`)
      if (opening && (here || drawsHere)) {
        // The visitor takes back a press whose page has not arrived.
        // With its hash: the router takes another hash for a scroll, which would not stop the pressed page.
        const page = location.pathname + location.search + location.hash
        event.preventDefault()
        stopRouteMotion()
        pressMenu(null)
        cancelDeferred()
        clearDrawNavigation()
        if (drawsHere) {
          // First, because a press meant for another address ends when the router writes this one.
          const taken = { source: new URL(opening, to).href, target: new URL(page, to).href }
          routeLinkedDraw(event, to.href, taken)
        }
        // The pressed page may already be loading; this navigation supersedes it.
        if (started) router.replace(page, { scroll: false })
        if (from !== null) scrollTo(0, from)
        committed()
        // Gacha never left. It takes the press now, or as it starts.
        if (drawsHere) document.dispatchEvent(new Event("luster-linked-draw"))
        return
      }
      if (here) {
        if (!to.hash && !location.hash) event.preventDefault()
        if (to.hash || !location.hash) return
      }
      event.preventDefault()
      stopRouteMotion()
      clearDrawNavigation()
      const target = to.pathname + to.search + to.hash
      const menu = menuPathOf(link)
      if (!menu) {
        cancelDeferred()
        committed()
        if (link.hasAttribute("data-free-draw")) {
          // From a 404 the Market opening screen can take a Draw press before Market commits.
          const marketOpening =
            event.isTrusted &&
            !asPagePath(location.pathname) &&
            opening === "/market" &&
            link.closest('[data-route-skeleton="/market"]')
          const drawNavigation = routeLinkedDraw(
            event,
            to.href,
            marketOpening ? { opening } : undefined,
          )
          if (drawNavigation && to.pathname !== location.pathname)
            tab.drawLinkNavigation = drawNavigation
        }
        try {
          const leaving = to.pathname !== location.pathname
          router.push(target)
          // Nothing takes this press back, so the page on screen ends what it was about to start.
          if (leaving) document.dispatchEvent(new Event("luster-leave"))
        } catch (error) {
          clearDrawNavigation()
          discardLinkedDraw()
          throw error
        }
        return
      }
      from ??= scrollY
      pressMenu(menu)
      fadeMenuPress(new URL(location.href), to)
      scrollTo(0, 0)
      go(target, from)
    }
    // Public markup only: the payload depends on the URL, its language and the exchange rate.
    let retryMarketWarm = false
    const wantedFromMarket = () => {
      if (documentPrefetchMayStart()) return true
      if (location.pathname === "/market") retryMarketWarm = true
      return false
    }
    const warmMenu = (prefetchOptions: Parameters<typeof router.prefetch>[1]) => {
      for (const { pathname, search } of document.querySelectorAll<HTMLAnchorElement>(
        "#main-navigation a",
      ))
        router.prefetch(pathname + search, prefetchOptions)
    }
    const warm = () => {
      const market = location.pathname === "/market"
      if (
        market &&
        retryMarketWarm &&
        (!documentPrefetchMayStart() || pressedMenu() || document.visibilityState !== "visible")
      )
        return
      retryMarketWarm = false
      warmMenu(market ? marketOptions : options)
    }
    // A payload lasts five minutes. A hidden tab waits until the visitor returns.
    const renew = () => {
      if (document.visibilityState === "visible") warm()
    }
    const warmAfterHistory = () => {
      if (pressedMenu() || document.visibilityState !== "visible") return
      warm()
    }
    const retryWarm = () => {
      if (location.pathname !== "/market") retryMarketWarm = false
      if (retryMarketWarm) warm()
    }
    const options = { kind: "full", onInvalidate: renew } as Parameters<typeof router.prefetch>[1]
    const marketOptions = { ...options, lusterPrefetchWanted: wantedFromMarket } as typeof options
    const release = (event: PopStateEvent) => {
      cancelDeferred()
      clearDrawNavigation()
      if (event.isTrusted) cancelOpening()
      else openingNavigation(asPagePath(location.pathname))
      pressMenu(null)
      committed()
    }
    let rest = () => {}
    let gone = false
    void pageStarted.then(() => {
      if (gone) return
      rest = whenIdle(() => {
        for (const src of openingImages) new Image().src = src
        warm()
      })
    })
    document.addEventListener("click", navigate)
    const releaseMenu = routeMenuPresses()
    document.addEventListener("luster-route", committed)
    document.addEventListener("luster-display", warm)
    document.addEventListener("luster-history-restored", warmAfterHistory)
    document.addEventListener("visibilitychange", renew)
    window.addEventListener("popstate", release)
    window.addEventListener("pagehide", clearDrawNavigation)
    window.addEventListener(prefetchResumedEvent, retryWarm)
    return () => {
      cancelDeferred()
      clearDrawNavigation()
      gone = true
      rest()
      document.removeEventListener("click", navigate)
      releaseMenu()
      document.removeEventListener("luster-route", committed)
      document.removeEventListener("luster-display", warm)
      document.removeEventListener("luster-history-restored", warmAfterHistory)
      document.removeEventListener("visibilitychange", renew)
      window.removeEventListener("popstate", release)
      window.removeEventListener("pagehide", clearDrawNavigation)
      window.removeEventListener(prefetchResumedEvent, retryWarm)
    }
  }, [router])
  return null
}

let currentPath: PagePath | null | undefined
// Whether the page on screen arrived by a client-side commit rather than with the document.
let committed = false

export function LiveControls({
  page,
  path,
  display,
}: {
  page: PageId | null
  path: PagePath | null
  display: Display
}) {
  useLayoutEffect(() => {
    if (page === "coin") {
      const frame = document.querySelector<HTMLElement>("#coin-page .coin-photo")
      const photo = frame?.querySelector("img")
      if (frame && photo && !frame.dataset.photo) revealCoinPhoto(frame, photo)
    }
    // Focus lays the new page out at once. In the next frame that layout is the frame's own, not an extra one
    // inside the commit that holds the frame back.
    if (currentPath !== undefined && currentPath !== path) {
      routeArrived(path, document.getElementById("content"))
      // The router focuses the page's first element in a microtask of this commit. The inner microtask here runs
      // after that one and before any input. If the focus moves after it, the visitor moved it and keeps it.
      let settled: Element | null = null
      queueMicrotask(() =>
        queueMicrotask(() => {
          settled = document.activeElement
        }),
      )
      requestAnimationFrame(() => {
        if (document.querySelector("dialog[data-deposit-handoff]:modal")) return
        const focused = document.activeElement
        if (focused === settled || focused === document.body)
          document.getElementById("content")?.focus({ preventScroll: true })
      })
    }
    const first = currentPath === undefined
    committed = !first
    currentPath = path
    pressMenu(null)
    document.dispatchEvent(new Event("luster-route"))
    const tab = drawTab()
    if (tab.drawLinkNavigation && tab.drawLinkNavigation.source !== location.href)
      delete tab.drawLinkNavigation
    const root = document.documentElement
    const rates = JSON.stringify(display.rates)
    // The new page was rendered for this display. When the document already shows it, relabelling every
    // text and price again would only rewrite the page inside the commit.
    const same =
      root.lang === display.locale &&
      root.dataset.currency === display.currency &&
      root.dataset.rates === rates &&
      root.dataset.rateDate === (display.rateDate ?? undefined)
    root.lang = display.locale
    root.dataset.currency = display.currency
    root.dataset.rates = rates
    if (display.rateDate) root.dataset.rateDate = display.rateDate
    else delete root.dataset.rateDate
    for (const link of document.querySelectorAll<HTMLAnchorElement>(
      ".site-header a[data-locale-path]",
    )) {
      const next = new URL(link.href)
      if (display.linkedLocale) next.searchParams.set("lang", display.locale)
      else next.searchParams.delete("lang")
      link.href = next.href
    }
    if (first || !same) updateDisplay()
  }, [display, page, path])
  useLayoutEffect(() => mountWalletControls(page, committed), [page, path])
  return null
}
