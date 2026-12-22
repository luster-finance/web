"use client"
import { usePathname } from "next/navigation"
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react"

import { asPagePath, metadataFor, type PagePath } from "../routes"
import { updateDisplay } from "./browser"
import { message } from "./messages"
import { currencyFor, locales, type Locale } from "./preferences"
import type { Display } from "./server"
const names = { en: "English", ja: "日本語", "zh-CN": "简体中文", ko: "한국어" }
const subscribeToHydration = () => () => {}
function subscribeToDisplay(change: () => void) {
  document.addEventListener("luster-display", change)
  return () => document.removeEventListener("luster-display", change)
}

function relabel(path: PagePath | null, locale: Locale) {
  const url = new URL(location.href)
  url.searchParams.set("lang", locale)
  history.replaceState(null, "", url)
  const meta = metadataFor(path, locale)
  for (const a of document.querySelectorAll<HTMLAnchorElement>("a[data-locale-path]"))
    a.href = a.dataset.localePath + "?lang=" + locale + a.hash
  const ld = document.querySelector<HTMLScriptElement>('script[type="application/ld+json"]')
  if (ld)
    ld.textContent = JSON.stringify({
      ...JSON.parse(ld.textContent ?? "{}"),
      inLanguage: locale,
      url: meta.openGraph.url,
    })
  document.title = meta.title
  document.querySelector("link[rel=canonical]")?.setAttribute("href", meta.openGraph.url)
  for (const name of [
    "description",
    "og:description",
    "twitter:description",
    "og:title",
    "twitter:title",
    "og:url",
  ])
    document
      .querySelector('meta[name="' + name + '"], meta[property="' + name + '"]')
      ?.setAttribute(
        "content",
        name === "og:url"
          ? meta.openGraph.url
          : name.endsWith("title")
            ? meta.title
            : meta.description,
      )
}

export function SiteMenu({ initial, children }: { initial: Display; children: ReactNode }) {
  const path = asPagePath(usePathname() ?? "")
  const locale = useSyncExternalStore(
    subscribeToDisplay,
    () => document.documentElement.lang as Locale,
    () => initial.locale,
  )
  const [open, setOpen] = useState(false)
  const choices = locales.filter((choice) => choice !== locale)
  const interactive = useSyncExternalStore(
    subscribeToHydration,
    () => true,
    () => false,
  )
  const menu = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const firstChoice = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    document.dispatchEvent(new Event("luster-header-menu"))
  }, [open])
  useLayoutEffect(() => {
    if (open) firstChoice.current?.focus({ preventScroll: true })
  }, [open])
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => {
      if (!(e.target instanceof Element)) return
      if (e.target.closest(".operation-toast, .account-trigger")) return
      if (menu.current?.contains(e.target) || trigger.current?.contains(e.target)) return
      const focus = document.activeElement
      if (focus === document.body || focus?.id === "content" || menu.current?.contains(focus))
        trigger.current?.focus({ preventScroll: true })
      setOpen(false)
    }
    const handOff = (event: Event) => {
      if (event.target !== trigger.current) setOpen(false)
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return
      e.preventDefault()
      setOpen(false)
      trigger.current?.focus({ preventScroll: true })
    }
    document.addEventListener("click", close)
    document.addEventListener("luster-header-menu-opening", handOff)
    document.addEventListener("keydown", escape)
    return () => {
      document.removeEventListener("click", close)
      document.removeEventListener("luster-header-menu-opening", handOff)
      document.removeEventListener("keydown", escape)
    }
  }, [open])
  function openMenu() {
    trigger.current?.dispatchEvent(new Event("luster-header-menu-opening", { bubbles: true }))
    setOpen(true)
  }
  function closeMenu() {
    trigger.current?.focus({ preventScroll: true })
    setOpen(false)
  }
  function choose(next: Locale) {
    closeMenu()
    document.cookie =
      "luster_locale=" +
      next +
      "; Path=/; Max-Age=31536000; SameSite=Lax" +
      (location.protocol === "https:" ? "; Secure" : "")
    relabel(path, next)
    document.documentElement.lang = next
    document.documentElement.dataset.currency = currencyFor(next)
    updateDisplay()
  }
  function onMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === "Tab") {
      closeMenu()
      return
    }
    if (event.key === " " && event.target instanceof HTMLAnchorElement) {
      event.preventDefault()
      event.target.click()
      return
    }
    const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'))
    const index = rows.findIndex((row) => row === event.target)
    const next = {
      ArrowDown: (index + 1) % rows.length,
      ArrowUp: (index + rows.length - 1) % rows.length,
      Home: 0,
      End: rows.length - 1,
    }[event.key]
    if (next === undefined) return
    event.preventDefault()
    rows[next]?.focus({ preventScroll: true })
  }
  return (
    <div className="site-menu">
      <button
        ref={trigger}
        type="button"
        className="menu-trigger"
        disabled={!interactive}
        aria-label={message("Menu", locale)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls="site-menu-panel"
        onClick={() => (open ? closeMenu() : openMenu())}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown") return
          event.preventDefault()
          if (open) firstChoice.current?.focus({ preventScroll: true })
          else openMenu()
        }}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M4 7h16M4 12h16M4 17h16"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
      </button>
      <div
        ref={menu}
        id="site-menu-panel"
        className="site-menu-panel"
        data-open={open ? "" : undefined}
        inert={!open}
        role="menu"
        aria-label={message("Menu", locale)}
        onKeyDown={onMenuKeyDown}
        onClick={(event) => {
          if (event.target instanceof Element && event.target.closest("a")) closeMenu()
        }}
      >
        <div className="menu-languages" role="group" aria-labelledby="site-menu-language-label">
          <svg
            id="site-menu-language-label"
            className="menu-globe"
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            role="img"
            aria-label={message("Language", locale)}
          >
            <circle cx="12" cy="12" r="9" />
            <ellipse cx="12" cy="12" rx="4" ry="9" />
            <path d="M3 12h18" />
          </svg>
          {choices.map((choice, index) => (
            <button
              key={choice}
              ref={index === 0 ? firstChoice : undefined}
              type="button"
              role="menuitem"
              lang={choice}
              tabIndex={-1}
              onClick={() => choose(choice)}
            >
              {names[choice]}
            </button>
          ))}
        </div>
        {children}
      </div>
    </div>
  )
}
