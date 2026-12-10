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
  const prefs = preferences(
    h.get("accept-language") ?? "",
    h.get("cf-ipcountry"),
    h.get("cookie") ?? "",
  )
  const linked = locales.find((l) => l === h.get("x-luster-url-language"))
  prefs.locale = linked ?? prefs.locale
  const snapshot = await displayRates()
  return {
    ...prefs,
    linkedLocale: !!linked,
    rates: snapshot?.rates ?? null,
    rateDate: snapshot?.date ?? null,
  }
})
