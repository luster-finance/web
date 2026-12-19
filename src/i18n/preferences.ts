export const locales = ["en", "ja", "zh-CN", "ko"] as const
export const currencies = ["USD", "JPY", "EUR", "CNY", "KRW"] as const
export type Locale = (typeof locales)[number]
export type Currency = (typeof currencies)[number]
export type Preferences = { locale: Locale; currency: Currency }
export type Rates = Partial<Record<Currency, number>>
function cookieValue(cookies: string, key: string) {
  const prefix = key + "="
  return cookies
    .split(";")
    .map((pair) => pair.trim())
    .find((pair) => pair.startsWith(prefix))
    ?.slice(prefix.length)
}

// The only place that decides the display currency: it follows the language, with no picker.
const currencyOf: Record<Locale, Currency> = { en: "USD", ja: "JPY", "zh-CN": "CNY", ko: "KRW" }
export const currencyFor = (locale: Locale): Currency => currencyOf[locale]

export function preferences(header: string, linked: Locale | null, cookies: string): Preferences {
  const languages = header
    .split(",")
    .map((item) => {
      const [tag, weight] = item.trim().split(";")
      const q = weight === undefined ? 1 : Number(/^\s*q=(\d(?:\.\d+)?)\s*$/i.exec(weight)?.[1])
      try {
        return { tag: new Intl.Locale(tag), q }
      } catch {
        return null
      }
    })
    .filter((row) => row !== null)
    .filter((row) => row.q > 0 && row.q <= 1)
    .sort((a, b) => b.q - a.q)
  const browser = languages
    .map(({ tag }) => locales.find((l) => l.split("-")[0] === tag.language))
    .find(Boolean)
  const saved = cookieValue(cookies, "luster_locale")
  const locale = linked ?? locales.find((l) => l === saved) ?? browser ?? "en"
  return { locale, currency: currencyFor(locale) }
}

// All rates come from one ECB publication and use the same numeraire.
export function fiat(
  amount: number,
  source: Currency,
  prefs: Preferences,
  rates: Rates | null,
  compact = false,
) {
  const from = rates?.[source],
    to = rates?.[prefs.currency]
  const convert =
    from !== undefined &&
    to !== undefined &&
    Number.isFinite(from) &&
    from > 0 &&
    Number.isFinite(to) &&
    to > 0
  const currency = convert ? prefs.currency : source
  const value = convert ? amount * (to / from) : amount
  const format = (short: boolean) => {
    const formatter = new Intl.NumberFormat(prefs.locale, {
      style: "currency",
      currency,
      ...(short ? { notation: "compact" as const, maximumFractionDigits: 1 } : {}),
      // A free draw reads $0, not $0.00.
      ...(value === 0 ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : {}),
    })
    return formatter
      .formatToParts(value)
      .map((part) => {
        if (part.type === "currency") {
          if (currency === "CNY") return "CN¥"
          if (currency === "JPY" && prefs.locale === "ja") return "￥"
        }
        return part.value
      })
      .join("")
  }
  const label = format(false)
  return compact && label.length > 10 ? format(true) : label
}
