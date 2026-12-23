import type { Events } from "../v3/types"
import type { RecentDraw } from "./machine"

export const settlements = ({ items }: Events): RecentDraw[] =>
  items
    .filter(({ kind, ok, serials }) => kind === "settle" && ok && serials.length === 1)
    .map(({ signature, serials, blockTime }) => ({ signature, serial: serials[0], blockTime }))
