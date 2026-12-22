import type { asset } from "../inventory/v3.ts"

export const coinTabs = ["Details", "Proof", "Activity"] as const

/** What the Details tab shows. It is fixed per coin, so the Worker and the coin module both draw it. */
export const coinDetails = (coin: ReturnType<typeof asset>) =>
  [
    ["Metal", coin.metal],
    ["Denomination", coin.denomination],
    ["Style", coin.culture],
    ["Period", coin.period],
    ["Motif", coin.motif],
    ["Mint", coin.issuer],
  ] as const
