"use client"
import { usePathname, useRouter } from "next/navigation"
import { type ReactNode, useEffect, useLayoutEffect } from "react"

import { mountShellControls, mountWalletControls } from "#wallet-controls"

import { revealCoinPhoto } from "./edition/coin-photo"
import { updateDisplay } from "./i18n/browser"
import type { Display } from "./i18n/server"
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
  const current = asPagePath(usePathname() ?? "")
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
      if (to.pathname === location.pathname && to.search === location.search) {
        if (!to.hash && !location.hash) event.preventDefault()
        if (to.hash || !location.hash) return
      }
      event.preventDefault()
      router.push(to.pathname + to.search + to.hash)
    }
    document.addEventListener("click", navigate)
    return () => document.removeEventListener("click", navigate)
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
