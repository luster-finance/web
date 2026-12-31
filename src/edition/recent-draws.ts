import type { Events } from "../v3/types"
import type { RecentDraw } from "./machine"

type RecentEvent = Events["items"][number]
export type RecentEvents = ReadonlyMap<string, RecentEvent>
type UnseenPurchase = { request: string; result?: string; slot?: number }
export type RecentSettlement = RecentDraw & { slot: number }
export const recentDrawLimit = 8

export function collectRecentEvents(
  items: RecentEvent[],
  collected = new Map<string, RecentEvent>(),
) {
  // A new event between page reads can move the last row of one page onto the next page.
  for (const item of items) if (!collected.has(item.signature)) collected.set(item.signature, item)
  return collected
}

export const isSettlement = ({ kind, ok, serials }: RecentEvent) =>
  kind === "settle" && ok && serials.length === 1

const drawOf = ({ signature, serials, blockTime }: RecentEvent): RecentDraw => ({
  signature,
  serial: serials[0],
  blockTime,
})

export const settlements = ({ items }: Pick<Events, "items">): RecentDraw[] =>
  Array.from(collectRecentEvents(items).values()).filter(isSettlement).map(drawOf)

export function requestSlot(events: RecentEvents, request: string) {
  const event = events.get(request)
  if (event?.kind === "request" && event.ok && Number.isSafeInteger(event.slot)) return event.slot
}

export function recentDraws(
  events: RecentEvents,
  shown: RecentSettlement[],
  unseen: UnseenPurchase[],
) {
  const hidden = new Set(unseen.map(({ result }) => result))
  let before = Infinity
  for (const { request, result, slot } of unseen) {
    if (result) continue
    before = Math.min(before, slot ?? requestSlot(events, request) ?? -Infinity)
  }
  const canShow = (draw: Pick<RecentSettlement, "signature" | "slot">) => {
    if (hidden.has(draw.signature)) return false
    if (before === Infinity) return true
    const event = events.get(draw.signature)
    const slot = event ? event.slot : draw.slot
    return Number.isSafeInteger(slot) && slot < before
  }
  const visible = Array.from(events.values())
    .filter((event) => isSettlement(event) && canShow(event))
    .map((event) => ({ ...drawOf(event), slot: event.slot }))
  // Keep proven earlier pulls even when they have moved off the index page.
  if (before !== Infinity)
    for (const draw of shown)
      if (canShow(draw) && !visible.some(({ signature }) => signature === draw.signature))
        visible.push(draw)
  return { visible: visible.slice(0, recentDrawLimit), canShow }
}
