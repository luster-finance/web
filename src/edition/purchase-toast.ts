// The one notice about the buyer's purchase. It is not the panel's own: a refund stays when the buyer leaves Gacha.
import type { PurchaseNotice, PurchaseState } from "../gacha/purchase-view"
import { onSession } from "../privy"
import { showToast } from "../toast"
import { txLink } from "../v3/view"
import { walletScope } from "../wallet-scope"

type Told = {
  notice: PurchaseNotice
  after: PurchaseState["after"]
  closed: boolean
  remove: () => void
  updateDetail?: (detail: string) => void
}
/** Kept after the buyer closes it, so the same thing is not told twice. */
let told: Told | undefined

/** How a purchase ended stays true. What cannot be read is only true until it can. */
const isEnding = ({ about }: PurchaseNotice) =>
  about === "refused" ||
  about === "refunded" ||
  about === "signatureTimeout" ||
  about === "walletDidNotSign"

export function clearPurchaseToast() {
  const last = told
  told = undefined
  last?.remove()
}

/** Leaving Gacha takes away what only its button can answer. */
export function leavePurchaseToast() {
  if (!told) return
  const { notice } = told
  if (isEnding(notice) && notice.stays && notice.about !== "walletDidNotSign") removeRetry(told)
  else clearPurchaseToast()
}

function setDetail(entry: Told, detail: string) {
  if (entry.closed || !entry.updateDetail || entry.notice.detail === detail) return
  entry.updateDetail(detail)
  entry.notice = { ...entry.notice, detail }
}

function removeRetry(entry: Told) {
  if (entry.notice.detailWithoutRetry) setDetail(entry, entry.notice.detailWithoutRetry)
}

/** `asked` when this state answers a press. */
export function tellPurchase(state: PurchaseState, notice: PurchaseNotice | null, asked: boolean) {
  // Another purchase has begun.
  if (told && state.own && isEnding(told.notice)) clearPurchaseToast()
  if (state.checking) {
    // What the buyer was told stands while the check runs. Once closed, the same answer may be told again.
    if (told?.closed && !isEnding(told.notice)) clearPurchaseToast()
    if (told) removeRetry(told)
    return
  }
  if (!notice) {
    if (told && !isEnding(told.notice)) clearPurchaseToast()
    return
  }
  // An unreadable balance and an expired press read the same, but each answers a press of its own.
  const answersPress = notice.about === "unreadable" && !!state.after && state.after !== told?.after
  if (told && notice.about === told.notice.about && !answersPress)
    return setDetail(told, notice.detail)
  // Nobody asked: the button already offers to check again.
  if (notice.about === "unreadable" && !asked) return
  clearPurchaseToast()
  show(notice, state.after)
}

function show(notice: PurchaseNotice, after: PurchaseState["after"]) {
  const { kind, title, detail, stays, signature } = notice
  const scope = walletScope()
  const next: Told = { notice, after, closed: false, remove: () => {} }
  const close = showToast({
    kind,
    title,
    wrapTitle: notice.about === "resultUnavailable" || notice.about === "quoteIssue",
    detail,
    stays,
    ...(notice.detailWithoutRetry && { onDetail: (update) => (next.updateDetail = update) }),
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
