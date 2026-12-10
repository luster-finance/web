import { currencies, type Rates } from "../src/i18n/preferences"

const url = "https://api.frankfurter.dev/v2/rates?base=EUR&quotes=USD,JPY,CNY,KRW&providers=ECB"
const day = 86_400_000
const quotes = currencies.filter((c) => c !== "EUR")
type Snapshot = { date: string; rates: Rates }
function current(date: string, now: number) {
  const timestamp = Date.parse(date + "T00:00:00Z")
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(timestamp) &&
    new Date(timestamp).toISOString().slice(0, 10) === date &&
    timestamp <= now &&
    now - timestamp < 7 * day
  )
}
// Each rate quotes one euro. All four crosses must come from the same publication.
export function referenceSnapshot(rows: unknown, now: number): Snapshot | null {
  if (!Array.isArray(rows) || rows.length !== quotes.length) return null
  const date: unknown = rows[0]?.date
  if (typeof date !== "string" || !current(date, now)) return null
  const rates: Rates = { EUR: 1 }
  for (const currency of quotes) {
    const row = rows.find((row) => row?.quote === currency)
    if (
      row?.base !== "EUR" ||
      row.date !== date ||
      typeof row.rate !== "number" ||
      !Number.isFinite(row.rate) ||
      row.rate <= 0
    )
      return null
    rates[currency] = row.rate
  }
  return { date, rates }
}

let saved: Snapshot | null = null
let retryAt = 0
export async function displayRates() {
  const now = Date.now()
  if (saved && !current(saved.date, now)) saved = null
  if (now < retryAt) return saved
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(2500) })
    const snapshot = response.ok ? referenceSnapshot(await response.json(), Date.now()) : null
    if (snapshot) {
      saved = snapshot
      retryAt = now + 3_600_000
      return saved
    }
  } catch {
    /* A still-current publication can serve through a temporary outage. */
  }
  const completed = Date.now()
  retryAt = completed + 60_000
  if (saved && !current(saved.date, completed)) saved = null
  return saved
}
