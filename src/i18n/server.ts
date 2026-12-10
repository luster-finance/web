import { env } from "cloudflare:workers"
import { headers } from "next/headers"
import { cache } from "react"

import { coingeckoClient } from "../../worker/coingecko"
import { locales, preferences, type Rates, type Preferences } from "./preferences"

export type Display = Preferences & { rates: Rates | null; mock?: boolean }
export const requestDisplay = cache(async (): Promise<Display> => {
  const h = await headers()
  const prefs = preferences(
    h.get("accept-language") ?? "",
    h.get("cf-ipcountry"),
    h.get("cookie") ?? "",
  )
  prefs.locale = locales.find((l) => l === h.get("x-luster-url-language")) ?? prefs.locale
  if (env.COINGECKO_PLAN === "mock")
    return { ...prefs, rates: { USD: 1, JPY: 150, CNY: 7.2, KRW: 1400, EUR: 0.9 }, mock: true }
  let rates: Rates | null = null
  try {
    rates = await coingeckoClient(env, {
      fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(1200) }),
    }).displayRates()
  } catch {
    /* The ticket and demo prizes have a known JPY face value. */
  }
  return { ...prefs, rates }
})
