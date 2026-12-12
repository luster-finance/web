"use client"
import { usePathname } from "next/navigation"
import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { createPortal } from "react-dom"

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
const phoneMenu = () => matchMedia("(max-width: 767px)").matches
function subscribeToWidth(change: () => void) {
  const media = matchMedia("(max-width: 767px)")
  media.addEventListener("change", change)
  return () => media.removeEventListener("change", change)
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

// The globe opens a menu of the four languages and nothing else. On phones it sits in the main menu and the
// languages open in place under it.
export function Switcher({ initial }: { initial: Display }) {
  const path = asPagePath(usePathname() ?? "")
  const mobile = useSyncExternalStore(subscribeToWidth, phoneMenu, () => false)
  const locale = useSyncExternalStore(
    subscribeToDisplay,
    () => document.documentElement.lang as Locale,
    () => initial.locale,
  )
  const [open, setOpen] = useState(false)
  const interactive = useSyncExternalStore(
    subscribeToHydration,
    () => true,
    () => false,
  )
  const menu = useRef<HTMLDivElement>(null),
    trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    menu.current
      ?.querySelector<HTMLButtonElement>("[aria-checked=true]")
      ?.focus({ preventScroll: true })
    const close = (e: PointerEvent) => {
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
  function choose(next: Locale) {
    setOpen(false)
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
  const button = (
    <button
      ref={trigger}
      type="button"
      className="pref-trigger"
      disabled={!interactive}
      aria-label={mobile ? undefined : message("Language", locale)}
      aria-haspopup="menu"
      aria-expanded={open}
      aria-controls="pref-panel"
      onClick={() => setOpen(!open)}
    >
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
      {mobile && <span className="menu-locale">{names[locale]}</span>}
    </button>
  )
  const list = (
    <div
      ref={menu}
      id={open ? "pref-panel" : undefined}
      className="pref-panel"
      data-open={open ? "" : undefined}
      inert={!open}
      role="menu"
      aria-label={message("Language", locale)}
    >
      {locales.map((l, i) => (
        <button
          key={l}
          type="button"
          role="menuitemradio"
          lang={l}
          aria-checked={locale === l}
          tabIndex={locale === l ? 0 : -1}
          onClick={() => choose(l)}
          onKeyDown={(e) => {
            const step = { ArrowDown: 1, ArrowUp: -1, Home: -i, End: locales.length - 1 - i }[e.key]
            if (step === undefined) return
            e.preventDefault()
            menu.current
              ?.querySelectorAll<HTMLButtonElement>("[role=menuitemradio]")
              [(i + step + locales.length) % locales.length].focus()
          }}
        >
          {names[l]}
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
            <path d="m3.5 8.5 3 3 6-7" fill="none" stroke="currentColor" strokeWidth="1.6" />
          </svg>
        </button>
      ))}
    </div>
  )
  const slot = mobile && document.getElementById("menu-pref-slot")
  return (
    <div className="preferences">
      {slot ? (
        createPortal(
          <>
            {button}
            {list}
          </>,
          slot,
        )
      ) : (
        <>
          {button}
          {list}
        </>
      )}
    </div>
  )
}
