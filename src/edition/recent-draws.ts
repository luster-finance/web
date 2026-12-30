import type { Events } from "../v3/types"
import type { RecentDraw } from "./machine"

type RecentEvent = Events["items"][number]
type UnseenPurchase = { request: string; result?: string }

export const isSettlement = ({ kind, ok, serials }: RecentEvent) =>
  kind === "settle" && ok && serials.length === 1

export const settlements = ({ items }: Pick<Events, "items">): RecentDraw[] =>
  items
    .filter(isSettlement)
    .map(({ signature, serials, blockTime }) => ({ signature, serial: serials[0], blockTime }))

export function recentDraws(
  events: RecentEvent[],
  shown: RecentDraw[],
  unseen: UnseenPurchase[],
): RecentDraw[] {
  const hidden = new Set(unseen.map(({ result }) => result))
  let before = Infinity
  for (const { request, result } of unseen) {
    if (result) continue
    const admitted = events.find(
      ({ kind, ok, signature }) => kind === "request" && ok && signature === request,
    )
    before = Math.min(
      before,
      admitted && Number.isSafeInteger(admitted.slot) ? admitted.slot : -Infinity,
    )
  }
  const visible = settlements({
    items: events.filter(
      ({ signature, slot }) =>
        !hidden.has(signature) &&
        (before === Infinity || (Number.isSafeInteger(slot) && slot < before)),
    ),
  })
  // Keep the previous row while the new settlements are withheld, even if they
  // filled the index page. A known result is excluded from both lists.
  if (before !== Infinity)
    for (const draw of shown)
      if (
        !hidden.has(draw.signature) &&
        !visible.some(({ signature }) => signature === draw.signature)
      )
        visible.push(draw)
  return visible.slice(0, 8)
}
