"use client"
import { useEffect, useRef, useState } from "react"

import { metadataFor, type PagePath } from "../routes"
import { updateDisplay } from "./browser"
import { message } from "./messages"
import { locales, currencies, type Locale, type Currency } from "./preferences"
import type { Display } from "./server"
const names = { en: "English", ja: "日本語", "zh-CN": "简体中文", ko: "한국어" }
export function Switcher({ initial, path }: { initial: Display; path: PagePath | null }) {
  const [prefs, setPrefs] = useState(initial)
  const [open, setOpen] = useState(false)
  const panel = useRef<HTMLDivElement>(null),
    trigger = useRef<HTMLButtonElement>(null)
  const t = (s: string) => message(s, prefs.locale)
  const available = (c: Currency) => c === "JPY" || Boolean(initial.rates?.JPY && initial.rates[c])
  const shown = available(prefs.currency) ? prefs.currency : "JPY"
  useEffect(() => {
    if (!open) return
    const root = panel.current
    root
      ?.querySelector<HTMLButtonElement>("[lang][aria-pressed=true]")
      ?.focus({ preventScroll: true })
    const close = (e: PointerEvent) => {
      if (!root?.contains(e.target as Node) && !trigger.current?.contains(e.target as Node))
        setOpen(false)
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false)
        trigger.current?.focus()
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
      const url = new URL(location.href)
      url.searchParams.set("lang", next.locale)
      history.replaceState(null, "", url)
      const meta = metadataFor(path, next.locale)
      for (const a of document.querySelectorAll<HTMLAnchorElement>("a[data-locale-path]"))
        a.href = a.dataset.localePath + "?lang=" + next.locale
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
  return (
    <div className="preferences">
      <button
        ref={trigger}
        type="button"
        className="pref-trigger"
        aria-label={t("Language and currency")}
        aria-expanded={open}
        aria-controls="pref-panel"
        onClick={() => setOpen(!open)}
      >
        {prefs.locale.slice(0, 2).toUpperCase()}
        <span> · {shown}</span>
      </button>
      {open && (
        <>
          <div className="pref-shade" onClick={() => setOpen(false)} aria-hidden="true" />
          <div
            ref={panel}
            id="pref-panel"
            className="pref-panel"
            role="group"
            aria-label={t("Language and currency")}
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
            {initial.mock && <small>{t("Demo exchange rates")}</small>}
            {currencies.some((c) => !available(c)) && (
              <small>{t("Exchange rates unavailable. Prices shown in JPY.")}</small>
            )}
          </div>
        </>
      )}
    </div>
  )
}
