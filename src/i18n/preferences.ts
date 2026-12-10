export const locales = ["en", "ja", "zh-CN", "ko"] as const
export const currencies = ["USD", "JPY", "EUR", "CNY", "KRW"] as const
export type Locale = (typeof locales)[number]
export type Currency = (typeof currencies)[number]
export type Preferences = { locale: Locale; currency: Currency }
export type Rates = Partial<Record<Currency, number>>
const euro = new Set("AT BE BG CY DE EE ES FI FR GR HR IE IT LT LU LV MT NL PT SI SK".split(" "))

export function preferences(header: string, country: string | null, cookies: string): Preferences {
  const saved = new Map(
    cookies.split(";").map((pair) => {
      const [key, value] = pair.trim().split("=")
      return [key, value]
    }),
  )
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
  const region =
    country && /^[A-Z]{2}$/.test(country) && country !== "XX"
      ? country
      : (languages[0]?.tag.region ??
        ({ ja: "JP", zh: "CN", ko: "KR" } as Record<string, string>)[
          languages[0]?.tag.language ?? ""
        ])
  const regional =
    region === "JP"
      ? "JPY"
      : region === "CN"
        ? "CNY"
        : region === "KR"
          ? "KRW"
          : euro.has(region ?? "")
            ? "EUR"
            : "USD"
  return {
    locale: locales.find((l) => l === saved.get("luster_locale")) ?? browser ?? "en",
    currency: currencies.find((c) => c === saved.get("luster_currency")) ?? regional,
  }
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
    })
    return formatter
      .formatToParts(value)
      .map((part) => (currency === "CNY" && part.type === "currency" ? "CN¥" : part.value))
      .join("")
  }
  const label = format(false)
  return compact && label.length > 10 ? format(true) : label
}
