"use client"

import { useEffect, useSyncExternalStore } from "react"

import { errorMessage } from "../i18n/error-messages"
import { locales, preferences, type Locale } from "../i18n/preferences"

function readPreference<T extends string>(read: () => T): T | "" {
  try {
    return read()
  } catch {
    return ""
  }
}

function browserLocale(): Locale {
  return (
    readPreference(() => {
      const query = readPreference(() => new URLSearchParams(location.search).get("lang") ?? "")
      return preferences(
        readPreference(() => navigator.languages.join(",")) ||
          readPreference(() => navigator.language),
        locales.find((locale) => locale === query) ?? null,
        readPreference(() => document.cookie),
      ).locale
    }) || "en"
  )
}

const subscribe = () => () => {}
const serverLocale = (): Locale => "en"

// The boundary replaces the root layout, so its styles travel with its own HTML.
const styles = `
#__next_error__ {
  color-scheme: light dark;
  --error-bg: #fff;
  --error-text: #171717;
  --error-digest: #666;
  --error-border: rgba(0, 0, 0, 0.08);
}
@media (prefers-color-scheme: dark) {
  #__next_error__ {
    --error-bg: #0a0a0a;
    --error-text: #ededed;
    --error-digest: #a0a0a0;
    --error-border: rgba(255, 255, 255, 0.14);
  }
}
#__next_error__ body {
  margin: 0;
  color: var(--error-text);
  background: var(--error-bg);
  font: 14px/21px system-ui, "Segoe UI", Roboto, Helvetica, Arial, sans-serif, "Apple Color Emoji", "Segoe UI Emoji";
}
#__next_error__ main {
  height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
}
#__next_error__ section {
  margin-top: -32px;
  max-width: 325px;
  padding: 32px 28px;
  text-align: left;
}
#__next_error__ svg { margin-bottom: 24px; }
#__next_error__ h1 {
  font-size: 24px;
  font-weight: 500;
  line-height: 32px;
  letter-spacing: -0.02em;
  margin: 0 0 12px;
}
#__next_error__ p { margin: 0 0 20px; }
#__next_error__ form {
  margin: 0;
  display: flex;
  gap: 8px;
  align-items: center;
}
#__next_error__ button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 32px;
  padding: 0 12px;
  font: inherit;
  font-weight: 500;
  line-height: 20px;
  border-radius: 6px;
  border: none;
  cursor: pointer;
  color: var(--error-bg);
  background: var(--error-text);
}
#__next_error__ button[type=button] {
  color: var(--error-text);
  background: transparent;
  border: 1px solid var(--error-border);
}
#__next_error__ footer {
  position: fixed;
  bottom: 32px;
  inset-inline: 0;
  text-align: center;
  font: 12px/18px ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
  color: var(--error-digest);
}
`

export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  const locale = useSyncExternalStore(subscribe, browserLocale, serverLocale)
  const digest = error.digest
  useEffect(() => {
    void import("@sentry/browser")
      .then(({ captureException }) =>
        captureException(error, { mechanism: { type: "react.error_boundary", handled: true } }),
      )
      .catch(() => {})
  }, [error])
  return (
    <html id="__next_error__" lang={locale}>
      <head>
        <style>{styles}</style>
      </head>
      <body>
        <main>
          <section>
            <svg aria-hidden="true" width="32" height="32" viewBox="-0.2 -1.5 32 32">
              <path
                fill="currentColor"
                d="M16.9328 0C18.0839 0.000116771 19.1334 0.658832 19.634 1.69531L31.4299 26.1309C32.0708 27.4588 31.1036 28.9999 29.6291 29H2.00215C0.527541 29 -0.439628 27.4588 0.201371 26.1309L11.9973 1.69531C12.4979 0.658823 13.5474 0.000116623 14.6984 0H16.9328ZM3.59493 26H28.0363L16.9328 3H14.6984L3.59493 26ZM15.8156 19C16.9202 19.0001 17.8156 19.8955 17.8156 21C17.8156 22.1045 16.9202 23 15.8156 23C14.7111 23 13.8156 22.1046 13.8156 21C13.8156 19.8954 14.7111 19 15.8156 19ZM17.3156 16.5H14.3156V8.5H17.3156V16.5Z"
              />
            </svg>
            <h1>{errorMessage("This page couldn’t load", locale)}</h1>
            <p>
              {errorMessage(
                digest
                  ? "A server error occurred. Reload to try again."
                  : "Reload to try again, or go back.",
                locale,
              )}
            </p>
            <form
              onSubmit={(event) => {
                event.preventDefault()
                location.reload()
              }}
            >
              <button type="submit">{errorMessage("Reload", locale)}</button>
              {!digest && (
                <button
                  type="button"
                  onClick={() => {
                    if (history.length > 1) history.back()
                    else location.href = "/"
                  }}
                >
                  {errorMessage("Back", locale)}
                </button>
              )}
            </form>
          </section>
        </main>
        {digest && <footer>ERROR {digest}</footer>}
      </body>
    </html>
  )
}
