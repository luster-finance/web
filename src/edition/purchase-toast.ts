// The one notice about the buyer's purchase. It is not the panel's own: a refund stays when the buyer leaves Gacha.
import type { PurchaseNotice, PurchaseState } from "../gacha/purchase-view"
import { onSession } from "../privy"
import { showToast } from "../toast"
import { txLink } from "../v3/view"
import { walletScope } from "../wallet-scope"

type Told = {
  notice: PurchaseNotice
  closed: boolean
  remove: () => void
  updateDetail?: (detail: string) => void
}
/** Kept after the buyer closes it, so the same thing is not told twice. */
let told: Told | undefined

/** How a purchase ended stays true. What cannot be read is only true until it can. */
const isEnding = ({ about }: PurchaseNotice) =>
  about === "refused" || about === "expired" || about === "refunded" || about === "signatureTimeout"

export function clearPurchaseToast() {
  const last = told
  told = undefined
  last?.remove()
}

/** Leaving Gacha takes away what only its button can answer. */
export function leavePurchaseToast() {
  if (!told) return
  if (isEnding(told.notice) && told.notice.stays) removeRetry(told)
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
export function tellPurchase(
  state: PurchaseState,
  notice: PurchaseNotice | null,
  asked: boolean,
  check?: () => void,
) {
  // Another purchase has begun.
  if (told && state.own && isEnding(told.notice)) clearPurchaseToast()
  if (state.own?.stage === "preparing" && told?.notice.about === "unreadable") {
    if (told.closed) clearPurchaseToast()
    return
  }
  if (state.checking) {
    // What the buyer was told stands while the check runs. Once closed, the same answer may be told again.
    const checkingRefusals = state.held && state.after?.kind === "refused"
    if (told?.closed && (checkingRefusals || !isEnding(told.notice))) clearPurchaseToast()
    if (told) removeRetry(told)
    if (notice?.about !== "refused" || checkingRefusals) return
  }
  if (!notice) {
    if (told && !isEnding(told.notice)) clearPurchaseToast()
    return
  }
  if (told && notice.about === told.notice.about) return setDetail(told, notice.detail)
  // Background reads alone do not tell the buyer why a press cannot start a purchase.
  if ((notice.about === "unreadable" || notice.about === "busy") && !asked) return
  clearPurchaseToast()
  show(notice, check)
}

function show(notice: PurchaseNotice, check?: () => void) {
  const { kind, title, detail, stays, signature } = notice
  const scope = walletScope()
  const next: Told = { notice, closed: false, remove: () => {} }
  const close = showToast({
    kind,
    title,
    detail,
    stays,
    action: notice.about === "unread" && check ? { label: "Check again", run: check } : undefined,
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
