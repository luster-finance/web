import type { Locale } from "../i18n/preferences"
import type { Detail } from "../v3/types"

type Price = { amount: string; currency: "SOL" | "USDC" | "JPY" }
export type ActivityKind = "mint" | "transfer" | "sale" | "listing" | "burn"
export type ActivityEvent = {
  id: string
  kind: ActivityKind
  slot: number
  time: number | null
  from: string | null
  to: string | null
  signature: string | null
  price: Price | null
}

// The public V3 API has no market history. This shape describes the isolated review input.
export type ActivityTrade = {
  id: string
  asset: string
  slot: number
  time: number | null
  signature: string | null
  seller: string | null
  price: Price | null
} & ({ kind: "listed" } | { kind: "sold"; buyer: string | null })

const kinds = { create: "mint", transfer: "transfer", burn: "burn" } as const
const address = (value: unknown) =>
  typeof value === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value) ? value : null
const signature = (value: unknown) =>
  typeof value === "string" && /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(value) ? value : null
const time = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 8.64e12
    ? value
    : null

export function activityEvents({
  serial,
  detail,
  trades = [],
}: {
  serial: number
  detail: Detail
  trades?: ActivityTrade[]
}): ActivityEvent[] | null {
  if (
    detail.asset?.serial !== serial ||
    !address(detail.asset.id) ||
    !Array.isArray(detail.history)
  )
    return null

  const events = new Map<string, ActivityEvent>()
  for (const row of detail.history) {
    if (!Number.isSafeInteger(row.slot)) continue
    const kind =
      row.kind === "create" || row.kind === "transfer" || row.kind === "burn"
        ? kinds[row.kind]
        : null
    if (!kind) continue
    const tx = signature(row.signature)
    const from = kind === "mint" ? null : address(row.from)
    const to = kind === "burn" ? null : address(row.to)
    const recordedTime = time(row.blockTime)
    // The detail API scopes these rows to one NFT. Distinct operations can share a transaction.
    const id = `chain:${JSON.stringify([row.signature, kind, row.slot, from, to, recordedTime])}`
    events.set(id, {
      id,
      kind,
      slot: row.slot,
      time: recordedTime,
      from,
      to,
      signature: tx,
      price: null,
    })
  }
  for (const row of trades) {
    if (row.asset !== detail.asset.id || !row.id || !Number.isSafeInteger(row.slot)) continue
    if (row.kind !== "sold" && row.kind !== "listed") continue
    const id = `market:${row.id}`
    events.set(id, {
      id,
      kind: row.kind === "sold" ? "sale" : "listing",
      slot: row.slot,
      time: time(row.time),
      from: address(row.seller),
      to: row.kind === "sold" ? address(row.buyer) : null,
      signature: signature(row.signature),
      price: row.price,
    })
  }
  return [...events.values()].sort(
    (a, b) => b.slot - a.slot || (b.time ?? 0) - (a.time ?? 0) || (a.id < b.id ? -1 : 1),
  )
}

export function activityPrice(price: Price | null, locale: Locale) {
  if (!price || !/^(SOL|USDC|JPY)$/.test(price.currency)) return null
  const parts = /^(\d{1,20})(?:\.(\d{1,9}))?$/.exec(price.amount)
  if (!parts) return null
  const whole = new Intl.NumberFormat(locale).format(BigInt(parts[1]))
  const fraction = parts[2]?.replace(/0+$/, "")
  return `${whole}${fraction ? "." + fraction : ""} ${price.currency}`
}
