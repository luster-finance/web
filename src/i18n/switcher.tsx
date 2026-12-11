"use client"
import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { createPortal } from "react-dom"

import { analyticsConsent, setChoice } from "../analytics/consent"
import { metadataFor, type PagePath } from "../routes"
import { updateDisplay } from "./browser"
import { message } from "./messages"
import { locales, currencies, currencyFor, type Locale, type Currency } from "./preferences"
import type { Display } from "./server"
const names = { en: "English", ja: "日本語", "zh-CN": "简体中文", ko: "한국어" }
const subscribeToHydration = () => () => {}
const phoneMenu = () => matchMedia("(max-width: 767px)").matches
function subscribeToWidth(change: () => void) {
  const media = matchMedia("(max-width: 767px)")
  media.addEventListener("change", change)
  return () => media.removeEventListener("change", change)
}
export function Switcher({ initial, path }: { initial: Display; path: PagePath | null }) {
  const mobile = useSyncExternalStore(subscribeToWidth, phoneMenu, () => false)
  const [prefs, setPrefs] = useState(initial)
  const [open, setOpen] = useState(false)
  const interactive = useSyncExternalStore(
    subscribeToHydration,
    () => true,
    () => false,
  )
  const enabled = useSyncExternalStore(
    analyticsConsent.subscribe,
    analyticsConsent.granted,
    () => false,
  )
  const [notice, setNotice] = useState<{ enabled: boolean; text: string } | null>(null)
  if (notice && notice.enabled !== enabled) setNotice(null)
  const opener = useRef<HTMLButtonElement | null>(null)
  const panel = useRef<HTMLDivElement>(null),
    trigger = useRef<HTMLButtonElement>(null)
  const t = (s: string) => message(s, prefs.locale)
  const available = (c: Currency) => c === "JPY" || Boolean(initial.rates?.JPY && initial.rates[c])
  const shown = available(prefs.currency) ? prefs.currency : "JPY"
  useEffect(() => {
    const footer = document.getElementById("analytics-preferences") as HTMLButtonElement | null
    const fromFooter = () => {
      opener.current = footer
      setNotice(null)
      setOpen(true)
    }
    footer?.addEventListener("click", fromFooter)
    return () => footer?.removeEventListener("click", fromFooter)
  }, [])
  useEffect(() => {
    const footer = document.getElementById("analytics-preferences")
    if (footer) {
      footer.textContent = message(enabled ? "Analytics: On" : "Analytics: Off", prefs.locale)
      footer.setAttribute("aria-expanded", String(open))
    }
  }, [enabled, open, prefs.locale])
  useEffect(() => {
    if (!open) return
    const root = panel.current
    root
      ?.querySelector<HTMLButtonElement>(
        opener.current === trigger.current
          ? "[lang][aria-pressed=true]"
          : ".analytics-pills [aria-pressed=true]",
      )
      ?.focus({ preventScroll: opener.current === trigger.current })
    const close = (e: PointerEvent) => {
      if (
        !root?.contains(e.target as Node) &&
        !trigger.current?.contains(e.target as Node) &&
        !document.getElementById("analytics-preferences")?.contains(e.target as Node)
      )
        setOpen(false)
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false)
        opener.current?.focus()
      }
    }
    document.addEventListener("pointerdown", close)
    document.addEventListener("keydown", escape)
    return () => {
      document.removeEventListener("pointerdown", close)
      document.removeEventListener("keydown", escape)
    }
  }, [open])
  function choose(change: { locale: Locale } | { currency: Currency }) {
    const next = { ...prefs, ...change }
    const [key, value] = Object.entries(change)[0]
    document.cookie =
      "luster_" +
      key +
      "=" +
      value +
      "; Path=/; Max-Age=31536000; SameSite=Lax" +
      (location.protocol === "https:" ? "; Secure" : "")
    if ("locale" in change) {
      next.currency = currencyFor(change.locale, document.cookie)
      const url = new URL(location.href)
      url.searchParams.set("lang", next.locale)
      history.replaceState(null, "", url)
      const meta = metadataFor(path, next.locale)
      for (const a of document.querySelectorAll<HTMLAnchorElement>("a[data-locale-path]"))
        a.href = a.dataset.localePath + "?lang=" + next.locale + a.hash
      const ld = document.querySelector<HTMLScriptElement>('script[type="application/ld+json"]')
      if (ld)
        ld.textContent = JSON.stringify({
          ...JSON.parse(ld.textContent ?? "{}"),
          inLanguage: next.locale,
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
      ]) {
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
    }
    document.documentElement.lang = next.locale
    document.documentElement.dataset.currency = next.currency
    setPrefs(next)
    updateDisplay()
  }
  const button = (
    <button
      ref={trigger}
      type="button"
      className="pref-trigger"
      disabled={!interactive}
      aria-label={t("Settings")}
      aria-expanded={open}
      aria-controls="pref-panel"
      onClick={() => {
        opener.current = trigger.current
        setNotice(null)
        setOpen(!open)
      }}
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
      <span className={mobile ? "menu-locale" : "sr-only"}>
        {names[prefs.locale]} · {shown}
      </span>
    </button>
  )
  const menu = mobile && document.getElementById("menu-pref-slot")
  return (
    <div className="preferences">
      {menu ? createPortal(button, menu) : button}
      {open && (
        <>
          <div className="pref-shade" onClick={() => setOpen(false)} aria-hidden="true" />
          <div
            ref={panel}
            id="pref-panel"
            className="pref-panel"
            role="group"
            aria-label={t("Settings")}
          >
            <fieldset>
              <legend>{t("Language")}</legend>
              {locales.map((l, i) => (
                <button
                  key={l}
                  type="button"
                  lang={l}
                  aria-pressed={prefs.locale === l}
                  onClick={() => choose({ locale: l })}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                      e.preventDefault()
                      panel.current
                        ?.querySelectorAll<HTMLButtonElement>("[lang]")
                        [
                          (i + (e.key === "ArrowDown" ? 1 : locales.length - 1)) % locales.length
                        ].focus()
                    }
                  }}
                >
                  {names[l]}
                  {l === prefs.locale && <span aria-hidden="true">✓</span>}
                </button>
              ))}
            </fieldset>
            <fieldset className="pref-currencies">
              <legend>{t("Currency")}</legend>
              {currencies.map((c) => (
                <button
                  type="button"
                  key={c}
                  disabled={!available(c)}
                  aria-pressed={shown === c}
                  onClick={() => choose({ currency: c })}
                >
                  {c}
                </button>
              ))}
            </fieldset>
            {currencies.some((c) => !available(c)) && (
              <small>{t("Exchange rates unavailable. Prices shown in JPY.")}</small>
            )}
            <fieldset className="pref-analytics">
              <legend>{t("Analytics")}</legend>
              <p>
                {t(
                  "Share usage data (pages viewed and buttons tapped) with Google Analytics to help improve Luster. Nothing is sent until you turn it on. Sign-in, wallets and trading work either way.",
                )}
              </p>
              <div className="pref-currencies analytics-pills">
                {[false, true].map((on) => (
                  <button
                    key={String(on)}
                    type="button"
                    aria-pressed={enabled === on}
                    onClick={() => {
                      const ok = setChoice(on ? "granted" : "denied")
                      setNotice({
                        enabled: ok && on,
                        text: ok
                          ? on
                            ? "Analytics on."
                            : "Analytics off. Nothing more is sent."
                          : "Could not save your choice. Analytics is off.",
                      })
                    }}
                  >
                    {t(on ? "On" : "Off")}
                  </button>
                ))}
              </div>
              <small aria-live="polite">{notice && t(notice.text)}</small>
            </fieldset>
          </div>
        </>
      )}
    </div>
  )
}
