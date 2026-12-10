// The terms a seller agreed to in a trade dialog, and the check that they still hold when the transaction is
// built. Kept apart from ./trade.ts so it can be tested without the wallet and Solana libraries.
import { split, type Royalties } from "./fees.ts"

export class TradeError extends Error {}
/** The market's fee or the coin's royalties changed after the dialog showed what the seller receives. */
export class TermsChanged extends TradeError {
  constructor() {
    super(
      "The fee or royalty changed after this was shown. Check the new amounts, then confirm again.",
    )
  }
}

/**
 * The seller's minimum proceeds for the transaction: exactly the amount the dialog showed. If the fee and
 * royalties read now no longer give that amount for this price, nothing is built and the seller is asked again;
 * the minimum is never recomputed to a lower figure behind their back.
 */
export function agreedProceeds(
  price: bigint,
  shown: bigint,
  now: { feeBps: number; royalties: Royalties | null },
) {
  if (split(price, now.feeBps, now.royalties).proceeds !== shown) throw new TermsChanged()
  return shown
}
