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
  const snapshot = import.meta.env.MODE === "design-review" ? null : await displayRates()
  return {
    ...prefs,
    linkedLocale: !!linked,
    rates: snapshot?.rates ?? null,
    rateDate: snapshot?.date ?? null,
  }
})
