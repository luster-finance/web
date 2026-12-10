import { env } from "cloudflare:workers"
import { headers } from "next/headers"
import { cache } from "react"

import { coingeckoClient } from "../../worker/coingecko"
import { currencies, locales, preferences, type Rates, type Preferences } from "./preferences"

export type Display = Preferences & { rates: Rates | null; mock?: boolean; linkedLocale?: boolean }
export const requestDisplay = cache(async (): Promise<Display> => {
  const h = await headers()
  const prefs = preferences(
    h.get("accept-language") ?? "",
    h.get("cf-ipcountry"),
    h.get("cookie") ?? "",
  )
  const linked = locales.find((l) => l === h.get("x-luster-url-language"))
  prefs.locale = linked ?? prefs.locale
  if (env.COINGECKO_PLAN === "mock")
    return {
      ...prefs,
      linkedLocale: !!linked,
      rates: { USD: 1, JPY: 150, CNY: 7.2, KRW: 1400, EUR: 0.9 },
      mock: true,
    }
  let rates: Rates | null = null
  try {
    rates = await coingeckoClient(env, {
      fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(1200) }),
    }).displayRates()
    if (!currencies.every((c) => rates?.[c])) rates = null
  } catch {
    /* The ticket and demo prizes have a known JPY face value. */
  }
  return { ...prefs, linkedLocale: !!linked, rates }
})
