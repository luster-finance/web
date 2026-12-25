// The one notice about the buyer's purchase. It is not the panel's own: a refund stays when the buyer leaves Gacha.
import type { PurchaseNotice, PurchaseState } from "../gacha/purchase-view"
import { onSession } from "../privy"
import { showToast } from "../toast"
import { txLink } from "../v3/view"
import { walletScope } from "../wallet-scope"

type Told = { notice: PurchaseNotice; closed: boolean; remove: () => void }
/** Kept after the buyer closes it, so the same thing is not told twice. */
let told: Told | undefined

/** How a purchase ended stays true. What cannot be read is only true until it can. */
const isEnding = ({ about }: PurchaseNotice) =>
  about === "refused" || about === "refunded" || about === "walletDidNotSign"

export function clearPurchaseToast() {
  const last = told
  told = undefined
  last?.remove()
}

/** Leaving Gacha takes away what only its button can answer. */
export function leavePurchaseToast() {
  if (
    told &&
    (!isEnding(told.notice) || !told.notice.stays || told.notice.about === "walletDidNotSign")
  )
    clearPurchaseToast()
}

/** `asked` when this state answers a press. */
export function tellPurchase(state: PurchaseState, notice: PurchaseNotice | null, asked: boolean) {
  // Another purchase has begun.
  if (told && state.own && isEnding(told.notice)) clearPurchaseToast()
  if (state.checking) {
    // What the buyer was told stands while the check runs. Once closed, the same answer may be told again.
    if (told?.closed && !isEnding(told.notice)) clearPurchaseToast()
    return
  }
  if (!notice) {
    if (told && !isEnding(told.notice)) clearPurchaseToast()
    return
  }
  if (notice.about === told?.notice.about) return
  // Nobody asked: the button already offers to check again.
  if (notice.about === "unreadable" && !asked) return
  clearPurchaseToast()
  show(notice)
}

function show(notice: PurchaseNotice) {
  const { kind, title, detail, stays, signature } = notice
  const scope = walletScope()
  const next: Told = { notice, closed: false, remove: () => {} }
  const close = showToast({
    kind,
    title,
    wrapTitle: notice.about === "resultUnavailable" || notice.about === "quoteIssue",
    detail,
    stays,
    link: signature ? txLink(signature, "Transaction") : undefined,
    onVisibility(visibility) {
      if (visibility === "dismissed") next.closed = true
    },
  })
  const off = onSession(() => {
    if (told === next && walletScope() !== scope) clearPurchaseToast()
  })
  next.remove = () => {
    off()
    close?.()
  }
  told = next
}
