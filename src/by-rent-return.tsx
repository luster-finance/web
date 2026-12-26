"use client"
import { useSyncExternalStore, type ReactNode } from "react"

const subscribe = () => () => {}
const documentReturnsRent = () => !!document.documentElement.dataset.rentReturns

// The refund policy in the words next to a fee. The layout puts the policy on <html> once per document, and the
// parts of a later route follow that mark, so two fees on one screen never name different policies.
export function ByRentReturn({
  rentReturns,
  returned,
  kept,
}: {
  rentReturns: boolean
  returned: ReactNode
  kept: ReactNode
}) {
  return useSyncExternalStore(subscribe, documentReturnsRent, () => rentReturns) ? returned : kept
}
