"use client"
import { usePathname } from "next/navigation"
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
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

export function SiteMenu({ initial }: { initial: Display }) {
  const path = asPagePath(usePathname() ?? "")
  const locale = useSyncExternalStore(
    subscribeToDisplay,
    () => document.documentElement.lang as Locale,
    () => initial.locale,
  )
  const [mode, setMode] = useState<"closed" | "menu" | "languages">("closed")
  const open = mode !== "closed"
  const expanded = mode === "languages"
  const interactive = useSyncExternalStore(
    subscribeToHydration,
    () => true,
    () => false,
  )
  const menu = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const language = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    document.dispatchEvent(new Event("luster-header-menu"))
  }, [mode])
  useLayoutEffect(() => {
    if (open) language.current?.focus({ preventScroll: true })
  }, [open])
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => {
      if (!(e.target instanceof Element)) return
      if (e.target.closest(".operation-toast, .account-trigger")) return
      if (menu.current?.contains(e.target) || trigger.current?.contains(e.target)) return
      const focus = document.activeElement
      if (focus === document.body || menu.current?.contains(focus))
        trigger.current?.focus({ preventScroll: true })
      setMode("closed")
    }
    const handOff = (event: Event) => {
      if (event.target !== trigger.current) setMode("closed")
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return
      e.preventDefault()
      setMode("closed")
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
    setMode("menu")
  }
  function choose(next: Locale) {
    setMode("closed")
    trigger.current?.focus({ preventScroll: true })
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
  function onMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === "Tab") {
      trigger.current?.focus({ preventScroll: true })
      setMode("closed")
      return
    }
    if (event.key === "ArrowRight" && event.target === language.current) {
      event.preventDefault()
      setMode("languages")
      return
    }
    if (event.key === "ArrowLeft" && expanded) {
      event.preventDefault()
      language.current?.focus({ preventScroll: true })
      setMode("menu")
      return
    }
    const rows = Array.from(
      menu.current?.querySelectorAll<HTMLButtonElement>(
        expanded ? '[role="menuitem"], [role="menuitemradio"]' : '[role="menuitem"]',
      ) ?? [],
    )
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
        onClick={() => {
          if (open) {
            trigger.current?.focus({ preventScroll: true })
            setMode("closed")
          } else openMenu()
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown") return
          event.preventDefault()
          if (open) language.current?.focus({ preventScroll: true })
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
      >
        <button
          ref={language}
          type="button"
          className="menu-language"
          role="menuitem"
          tabIndex={-1}
          aria-label={message("Language", locale) + ": " + names[locale]}
          aria-expanded={expanded}
          aria-controls="site-menu-languages"
          onClick={() => {
            language.current?.focus({ preventScroll: true })
            setMode(expanded ? "menu" : "languages")
          }}
        >
          <svg
            width="18"
            height="18"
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
          <span lang={locale}>{names[locale]}</span>
          <svg
            className="menu-chevron"
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="m4 6 4 4 4-4"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
        <div
          id="site-menu-languages"
          role="group"
          aria-label={message("Language", locale)}
          hidden={!open || !expanded}
        >
          {locales.map((l) => (
            <button
              key={l}
              type="button"
              role="menuitemradio"
              lang={l}
              aria-checked={locale === l}
              tabIndex={-1}
              onClick={() => choose(l)}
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
