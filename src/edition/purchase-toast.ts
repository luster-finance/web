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
  about === "expired" ||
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
  // An unreadable balance and an expired press read the same, but each answers a press of its own.
  // A page that is out of date answers every press with the way to reload it.
  const answersPress =
    notice.about === "quoteIssue"
      ? asked && !!told?.closed
      : notice.about === "unreadable" &&
        !!state.after &&
        state.after !== told?.after &&
        (told?.closed || state.after.kind !== told?.after?.kind)
  if (told && notice.about === told.notice.about && !answersPress) {
    told.after = state.after
    return setDetail(told, notice.detail)
  }
  // Background reads alone do not tell the buyer why a press cannot start a purchase.
  if ((notice.about === "unreadable" || notice.about === "busy") && !asked) return
  clearPurchaseToast()
  show(notice, state, check)
}

function actionOf({ about }: PurchaseNotice, { quoteIssue }: PurchaseState, check?: () => void) {
  if (about === "quoteIssue" && quoteIssue === "reload")
    return { label: "Reload this page", run: () => location.reload() }
  if ((about === "unread" || about === "resultUnavailable") && check)
    return { label: "Check again", run: check }
}

function show(notice: PurchaseNotice, state: PurchaseState, check?: () => void) {
  const { kind, title, detail, stays, signature } = notice
  const scope = walletScope()
  const next: Told = { notice, after: state.after, closed: false, remove: () => {} }
  const close = showToast({
    kind,
    title,
    wrapTitle: notice.about === "resultUnavailable" || notice.about === "quoteIssue",
    detail,
    stays,
    action: actionOf(notice, state, check),
    ...(notice.detailWithoutRetry && {
      onDetail(update) {
        const retryableFailure = "The purchase didn’t go through. You can draw again."
        next.updateDetail = (value) => update(value, value === retryableFailure)
        if (detail === retryableFailure) next.updateDetail(detail)
      },
    }),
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
