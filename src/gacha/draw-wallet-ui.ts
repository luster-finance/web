import { aboutSol, sol } from "./purchase-view"

export type ShownDrawAmounts = { price: number | null; cost: number | null }

export function displayedSol(text: string): number | null {
  const match = /^(?:[≈約约약]\s*)?(\d+)(?:\.(\d{1,9}))?\s+SOL$/.exec(text.trim())
  if (!match) return null
  const [, whole, fraction = ""] = match
  const lamports = Number(whole + fraction.padEnd(9, "0"))
  return Number.isSafeInteger(lamports) ? lamports : null
}

export function mayHideDrawWalletUI(
  shown: ShownDrawAmounts | undefined,
  price: number,
  cost: number,
) {
  if (
    !shown ||
    shown.price === null ||
    shown.cost === null ||
    !Number.isSafeInteger(shown.price) ||
    !Number.isSafeInteger(shown.cost)
  )
    return false
  const nextPrice = displayedSol(sol(price))
  const nextCost = displayedSol(aboutSol(cost))
  return (
    nextPrice !== null && nextCost !== null && nextPrice <= shown.price && nextCost <= shown.cost
  )
}
