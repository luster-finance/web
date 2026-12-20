"use client"
import { usePathname } from "next/navigation"
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react"
import type { KeyboardEvent as ReactKeyboardEvent } from "react"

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

const globe = (
  <svg
    width="20"
    height="20"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    aria-hidden="true"
  >
    <circle cx="12" cy="12" r="9" />
    <ellipse cx="12" cy="12" rx="4" ry="9" />
    <path d="M3 12h18" />
  </svg>
)

// LUS-133 mock: the header's left-end menu. Its one section today is the language; the standalone globe is gone.
export function SiteMenu({ initial }: { initial: Display }) {
  const path = asPagePath(usePathname() ?? "")
  const locale = useSyncExternalStore(
    subscribeToDisplay,
    () => document.documentElement.lang as Locale,
    () => initial.locale,
  )
  const [open, setOpen] = useState(false)
  const [languages, setLanguages] = useState(false)
  const interactive = useSyncExternalStore(
    subscribeToHydration,
    () => true,
    () => false,
  )
  const menu = useRef<HTMLDivElement>(null),
    trigger = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    document.dispatchEvent(new Event("luster-header-menu"))
  }, [open, languages])
  useEffect(() => {
    if (!open) return
    menu.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus({ preventScroll: true })
    const close = (e: PointerEvent) => {
      if (e.target instanceof Element && e.target.closest(".operation-toast")) return
      if (!menu.current?.contains(e.target as Node) && !trigger.current?.contains(e.target as Node))
        setOpen(false)
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return
      setOpen(false)
      trigger.current?.focus()
    }
    document.addEventListener("pointerdown", close)
    document.addEventListener("keydown", escape)
    return () => {
      document.removeEventListener("pointerdown", close)
      document.removeEventListener("keydown", escape)
    }
  }, [open])
  function show(next: boolean) {
    setOpen(next)
    setLanguages(false)
  }
  function choose(next: Locale) {
    show(false)
    trigger.current?.focus()
    if (next === locale) return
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
  // Roving focus over the visible rows: the language row, then the four languages while expanded.
  function move(e: ReactKeyboardEvent) {
    const rows = [
      ...(menu.current?.querySelectorAll<HTMLElement>("[role^=menuitem]:not([hidden] *)") ?? []),
    ]
    const i = rows.indexOf(document.activeElement as HTMLElement)
    const next = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: rows.length - 1 }[e.key]
    if (next === undefined) return
    e.preventDefault()
    rows[(next + rows.length) % rows.length]?.focus()
  }
  const label = message("Language", locale)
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
        onClick={() => show(!open)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault()
            show(true)
          }
        }}
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M4 7h16M4 12h16M4 17h16" />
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
        onKeyDown={move}
      >
        <button
          type="button"
          role="menuitem"
          className="menu-language"
          tabIndex={-1}
          aria-expanded={languages}
          aria-controls="site-menu-languages"
          aria-label={label + ": " + names[locale]}
          onClick={() => setLanguages(!languages)}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight" && !languages) {
              e.preventDefault()
              setLanguages(true)
            }
          }}
        >
          {globe}
          <span className="menu-language-name" lang={locale}>
            {names[locale]}
          </span>
          <svg
            className="menu-chevron"
            viewBox="0 0 16 16"
            width="16"
            height="16"
            aria-hidden="true"
          >
            <path
              d="m4 6 4 4 4-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
        <div id="site-menu-languages" role="group" aria-label={label} hidden={!languages}>
          {locales.map((l) => (
            <button
              key={l}
              type="button"
              role="menuitemradio"
              lang={l}
              aria-checked={locale === l}
              tabIndex={-1}
              onClick={() => choose(l)}
              onKeyDown={(e) => {
                if (e.key !== "ArrowLeft") return
                e.preventDefault()
                setLanguages(false)
                menu.current?.querySelector<HTMLElement>(".menu-language")?.focus()
              }}
            >
              {names[l]}
              <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                <path d="m3.5 8.5 3 3 6-7" fill="none" stroke="currentColor" strokeWidth="1.6" />
              </svg>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
