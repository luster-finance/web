"use client"
import { usePathname, useRouter } from "next/navigation"
import { type ReactNode, useEffect, useLayoutEffect } from "react"

import { mountShellControls, mountWalletControls } from "#wallet-controls"

import { openingImages } from "./coin-grid"
import { revealCoinPhoto } from "./edition/coin-photo"
import { updateDisplay } from "./i18n/browser"
import type { Display } from "./i18n/server"
import { whenIdle } from "./idle"
import { menuPathOf, pressedMenu, pressMenu, usePressedMenu } from "./menu-press"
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
  const path = usePathname()
  useEffect(mountShellControls, [])
  useEffect(() => {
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
      if (to.origin !== location.origin || !asPagePath(to.pathname)) return
      const here = to.pathname === location.pathname && to.search === location.search
      if (here && pressedMenu()) {
        // The visitor takes back a press whose page has not arrived.
        event.preventDefault()
        router.replace(to.pathname + to.search)
        pressMenu(null)
        return
      }
      if (here) {
        if (!to.hash && !location.hash) event.preventDefault()
        if (to.hash || !location.hash) return
      }
      event.preventDefault()
      // The router saves the scroll position of this page before the pressed one takes its place.
      router.push(to.pathname + to.search + to.hash)
      pressMenu(menuPathOf(link))
      if (pressedMenu()) scrollTo(0, 0)
    }
    // Public markup only: the payload depends on the URL, its language and the exchange rate.
    const warm = () => {
      for (const { pathname, search } of document.querySelectorAll<HTMLAnchorElement>(
        "#main-navigation a",
      ))
        router.prefetch(pathname + search, options)
    }
    // A payload lasts five minutes. A hidden tab waits until the visitor returns.
    const renew = () => {
      if (document.visibilityState === "visible") warm()
    }
    const options = { kind: "full", onInvalidate: renew } as Parameters<typeof router.prefetch>[1]
    const release = () => pressMenu(null)
    const rest = whenIdle(() => {
      for (const src of openingImages) new Image().src = src
      warm()
    })
    document.addEventListener("click", navigate)
    document.addEventListener("luster-display", warm)
    document.addEventListener("visibilitychange", renew)
    window.addEventListener("popstate", release)
    return () => {
      rest()
      document.removeEventListener("click", navigate)
      document.removeEventListener("luster-display", warm)
      document.removeEventListener("visibilitychange", renew)
      window.removeEventListener("popstate", release)
    }
  }, [router])
  useLayoutEffect(() => {
    document.getElementById("menu-toggle")?.setAttribute("aria-expanded", "false")
  }, [path])
  return null
}

let currentPath: PagePath | null | undefined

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
    if (currentPath !== undefined && currentPath !== path) {
      const target = document.getElementById("content")
      target?.focus({ preventScroll: true })
    }
    currentPath = path
    pressMenu(null)
    document.dispatchEvent(new Event("luster-route"))
    const root = document.documentElement
    root.lang = display.locale
    root.dataset.currency = display.currency
    root.dataset.rates = JSON.stringify(display.rates)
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
    updateDisplay()
  }, [display, page, path])
  useLayoutEffect(() => mountWalletControls(page), [page, path])
  return null
}
