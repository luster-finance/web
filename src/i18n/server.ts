import { headers } from "next/headers"
import { cache } from "react"

import { displayRates } from "../../worker/display-rates"
import { locales, preferences, type Rates, type Preferences } from "./preferences"

export type Display = Preferences & {
  rates: Rates | null
  rateDate: string | null
  linkedLocale?: boolean
}
export const requestDisplay = cache(async (): Promise<Display> => {
  const h = await headers()
  const linked = locales.find((l) => l === h.get("x-luster-url-language"))
  const prefs = preferences(h.get("accept-language") ?? "", linked ?? null, h.get("cookie") ?? "")
  // The signed-out and signed-in design fixtures never fetch exchange rates.
  const snapshot =
    import.meta.env.MODE === "design-review"
      ? { rates: { EUR: 1, USD: 1.0754, JPY: 174.07, CNY: 7.1966, KRW: 1425.31 }, date: null }
      : await displayRates()
  return {
    ...prefs,
    linkedLocale: !!linked,
    rates: snapshot?.rates ?? null,
    rateDate: snapshot?.date ?? null,
  }
})
