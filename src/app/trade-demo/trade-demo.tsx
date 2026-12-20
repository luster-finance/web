"use client"

import { useEffect, useSyncExternalStore, useRef, useState } from "react"

import { startOperation } from "../../analytics/browser"
import { AnalyticsScreen } from "../../analytics/screen"
import { bindSheet } from "../../edition/sheet"
import { message } from "../../i18n/messages"
import type { Locale } from "../../i18n/preferences"
import { asset, coinDisplayName } from "../../inventory/v3"
import { parseSol, sol } from "./amount"

const coin = asset(79)
const name = coinDisplayName(coin)
const storageKey = "luster:trade-demo:79:v1"
const people = ["Mira", "Noor"] as const
type Person = (typeof people)[number]
type Sale = { buyer: Person; lamports: string }
type Book = { person: Person; listing: string | null; sales: Sale[] }
const initial: Book = {
  person: "Mira",
  listing: null,
  sales: [
    { buyer: "Noor", lamports: "200000000" },
    { buyer: "Mira", lamports: "250000000" },
  ],
}
const other = (person: Person) => (person === "Mira" ? "Noor" : "Mira")
const validAmount = (value: unknown) =>
  typeof value === "string" && /^[1-9]\d{0,19}$/.test(value) && BigInt(value) < 1n << 64n

function saved(value: string | null): Book {
  try {
    const raw = JSON.parse(value || "null")
    if (
      raw &&
      people.includes(raw.person) &&
      (raw.listing === null || validAmount(raw.listing)) &&
      Array.isArray(raw.sales) &&
      raw.sales.length >= 2 &&
      raw.sales.every((s: Sale) => s && people.includes(s.buyer) && validAmount(s.lamports))
    )
      return raw
  } catch {
    /* A fresh tab can always start from the sample history. */
  }
  return initial
}

let unsaved: string | null = null
function snapshot() {
  try {
    return unsaved ?? sessionStorage.getItem(storageKey) ?? ""
  } catch {
    return unsaved ?? ""
  }
}
function subscribe(notify: () => void) {
  window.addEventListener("luster:demo", notify)
  return () => window.removeEventListener("luster:demo", notify)
}
function save(book: Book) {
  const value = JSON.stringify(book)
  try {
    sessionStorage.setItem(storageKey, value)
    unsaved = null
  } catch {
    unsaved = value
  }
  window.dispatchEvent(new Event("luster:demo"))
  return unsaved === null
}
export function TradeDemo({ locale }: { locale: Locale }) {
  // Oxc 0.156 replaces the chart's BigInt literal with undefined when compiled.
  "use no memo"

  const t = (s: string) => message(s, locale)
  const value = useSyncExternalStore(subscribe, snapshot, () => null)
  const ready = value !== null
  const book = saved(value)
  const [price, setPrice] = useState("0.375")
  const complete = useRef<(() => void) | undefined>(undefined)
  const purchaseClick = useRef<MouseEvent | undefined>(undefined)
  const dialog = useRef<HTMLDialogElement>(null)
  const motion = useRef<ReturnType<typeof bindSheet> | null>(null)
  useEffect(() => {
    const controls = bindSheet(dialog.current!)
    motion.current = controls
    return () => {
      controls.dispose()
      motion.current = null
    }
  }, [])
  const latest = book.sales.at(-1)!
  const owner = latest.buyer
  const owns = owner === book.person
  const amount = parseSol(price)
  const ask = book.listing
  const unit = (raw: string) => sol(raw) + " " + t("demo SOL")
  function confirm(event?: MouseEvent) {
    if (!motion.current?.isOpen) return
    let persisted = false
    if (owns && !ask && amount) persisted = save({ ...book, listing: amount.toString() })
    else if (!owns && ask)
      persisted = save({
        ...book,
        listing: null,
        sales: [...book.sales, { buyer: book.person, lamports: ask }],
      })
    if (persisted) complete.current?.()
    motion.current?.close(event)
  }
  const amounts = book.sales.map((s) => BigInt(s.lamports))
  const low = amounts.reduce((a, b) => (a < b ? a : b))
  const high = amounts.reduce((a, b) => (a > b ? a : b))
  const points = amounts.map((n, i) => ({
    x: 10 + (i / (amounts.length - 1)) * 280,
    y: high === low ? 48 : 85 - Number(((n - low) * 7000n) / (high - low)) / 100,
  }))
  return (
    <div className="trade-demo">
      <AnalyticsScreen screen="trade_demo" />
      <header>
        <a href={"/?lang=" + locale} aria-label={t("Market")}>
          <img src="/brand/lockup-ink.svg" alt="Luster" width="116" height="26" />
        </a>
        <nav aria-label={t("Language")}>
          {(
            [
              ["en", "EN"],
              ["ja", "日本語"],
              ["zh-CN", "中文"],
              ["ko", "한국어"],
            ] as const
          ).map(([l, label]) => (
            <a
              key={l}
              lang={l}
              href={"?lang=" + l}
              aria-current={locale === l ? "page" : undefined}
            >
              {label}
            </a>
          ))}
        </nav>
      </header>
      <main id="content" className="demo-card">
        <div className="demo-product">
          <img src={"/inventory/v3/images/" + coin.image} alt="" width="160" height="160" />
          <div>
            <span className="demo-tagline">DEMO</span>
            <h1>{name}</h1>
            <p>{t("Two fictional collectors share this coin in your tab.")}</p>
          </div>
        </div>
        <div className="demo-facts">
          <div>
            <small>{t("Owner")}</small>
            <strong>{owner}</strong>
          </div>
          <div>
            <small>{t("Last sale")}</small>
            <strong>{unit(latest.lamports)}</strong>
          </div>
          {ask && (
            <div>
              <small>{t("Asking price")}</small>
              <strong>{unit(ask)}</strong>
            </div>
          )}
        </div>
        <section className="demo-controls" aria-label={t("Demo participant")}>
          <label>
            {t("Demo participant")}{" "}
            <select
              value={book.person}
              disabled={!ready}
              onChange={(e) =>
                save({ ...book, person: e.target.value === "Noor" ? "Noor" : "Mira" })
              }
            >
              {people.map((p) => (
                <option key={p}>{p}</option>
              ))}
            </select>
          </label>
          {owns && ask ? (
            <button
              className="btn btn-secondary"
              onClick={() => save({ ...book, person: other(owner) })}
            >
              {t("Switch to buyer")}
            </button>
          ) : (
            <button
              className="btn btn-secondary"
              disabled={!ready || (!owns && !ask)}
              onClick={(event) => {
                motion.current?.open(true, event.currentTarget)
                complete.current = startOperation(owns ? "list" : "buy", "demo")
              }}
            >
              {t(owns ? "List for sale" : "Buy now")}
            </button>
          )}
        </section>
        <figure aria-label={t("Price history")} className="demo-chart">
          <figcaption>
            <h2>{t("Price history")}</h2>
            <span className="demo-tagline">DEMO</span>
          </figcaption>
          <div className="demo-chart-line">
            <svg viewBox="0 0 300 100" preserveAspectRatio="none" aria-hidden="true">
              <polyline points={points.map((p) => p.x + "," + p.y).join(" ")} />
            </svg>
            {points.map((p, i) => (
              <i
                key={i}
                style={{ left: p.x / 3 + "%", top: p.y + "%" }}
                title={unit(book.sales[i].lamports)}
              />
            ))}
          </div>
          <div className="demo-axis">
            <span>{unit(book.sales[0].lamports)}</span>
            <strong>{unit(latest.lamports)}</strong>
          </div>
        </figure>
        <section className="demo-history">
          <h2>{t("Sale history")}</h2>
          <ol reversed>
            {book.sales
              .map((s, i) => (
                <li key={i}>
                  <div>
                    <strong>
                      {other(s.buyer)} → {s.buyer}
                    </strong>
                    <small>{t(i < 2 ? "Sample sale" : "Sale in this tab")}</small>
                  </div>
                  <span>{unit(s.lamports)}</span>
                </li>
              ))
              .reverse()}
          </ol>
        </section>
        <footer>
          <a href={"/profile?lang=" + locale}>{t("Devnet profile")}</a>
          <button
            className="link-button"
            disabled={!ready}
            onClick={() => {
              save(initial)
              setPrice("0.375")
            }}
          >
            {t("Reset demo")}
          </button>
        </footer>
      </main>
      <dialog ref={dialog} className="sheet narrow demo-confirm" aria-labelledby="demo-title">
        <button
          className="sheet-close"
          aria-label={t("Close")}
          onClick={(event) => motion.current?.close(event.nativeEvent)}
        >
          ×
        </button>
        <form
          className="sheet-body"
          onInvalid={() => {
            purchaseClick.current = undefined
          }}
          onSubmit={(e) => {
            e.preventDefault()
            const click = purchaseClick.current
            purchaseClick.current = undefined
            confirm(click)
          }}
        >
          <div className="demo-dialog-title">
            <h2 id="demo-title">{t(owns ? "List for sale" : "Buy now")}</h2>
            <span className="demo-tagline">DEMO</span>
          </div>
          <p>{name}</p>
          {owns ? (
            <label>
              {t("Asking price")} ({t("demo SOL")})
              <input
                className="text-input"
                inputMode="decimal"
                autoComplete="off"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
              />
            </label>
          ) : (
            <p className="demo-total">
              {owner} → {book.person}
              <strong>{ask && unit(ask)}</strong>
            </p>
          )}
          <small>{t("This demo never moves real assets.")}</small>
          <button
            className="btn btn-primary"
            disabled={owns ? !amount || !!ask : !ask}
            onClick={
              owns
                ? undefined
                : (event) => {
                    purchaseClick.current = event.nativeEvent
                  }
            }
          >
            {t(owns ? "Confirm listing" : "Confirm purchase")}
          </button>
        </form>
      </dialog>
    </div>
  )
}
