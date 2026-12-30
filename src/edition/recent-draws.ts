import type { Events } from "../v3/types"
import type { RecentDraw } from "./machine"

type RecentEvent = Events["items"][number]
type UnseenPurchase = { request: string; result?: string; slot?: number }
export type RecentSettlement = RecentDraw & { slot: number }

export const isSettlement = ({ kind, ok, serials }: RecentEvent) =>
  kind === "settle" && ok && serials.length === 1

const drawOf = ({ signature, serials, blockTime }: RecentEvent): RecentDraw => ({
  signature,
  serial: serials[0],
  blockTime,
})

export const settlements = ({ items }: Pick<Events, "items">): RecentDraw[] =>
  items.filter(isSettlement).map(drawOf)

export function requestSlot(items: RecentEvent[], request: string) {
  return items.find(
    ({ kind, ok, signature, slot }) =>
      kind === "request" && ok && signature === request && Number.isSafeInteger(slot),
  )?.slot
}

export function recentDraws(
  events: RecentEvent[],
  shown: RecentSettlement[],
  unseen: UnseenPurchase[],
) {
  const hidden = new Set(unseen.map(({ result }) => result))
  let before = Infinity
  for (const { request, result, slot } of unseen) {
    if (result) continue
    before = Math.min(before, slot ?? requestSlot(events, request) ?? -Infinity)
  }
  const canShow = ({ signature, slot }: { signature: string; slot: number }) =>
    !hidden.has(signature) && (before === Infinity || (Number.isSafeInteger(slot) && slot < before))
  const visible = events
    .filter((event) => isSettlement(event) && canShow(event))
    .map((event) => ({ ...drawOf(event), slot: event.slot }))
  // Keep proven earlier pulls even when they have moved off the index page.
  if (before !== Infinity)
    for (const draw of shown)
      if (canShow(draw) && !visible.some(({ signature }) => signature === draw.signature))
        visible.push(draw)
  return { visible: visible.slice(0, 8), canShow }
}
