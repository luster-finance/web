import { noticeIcon, showToast, type ToastVisibility } from "./toast"
import { h } from "./ui"

const messages = {
  login: "Couldn’t sign in.",
  logout: "Couldn’t sign out.",
  quote: "Couldn’t get a quote.",
  payment: "Payment didn’t go through.",
  draw: "Couldn’t complete the draw.",
  unconfirmed: "We couldn’t confirm the result. Check Profile.",
  unconfirmedPayment: "We couldn’t confirm the payment. Check payment status.",
} as const

type Failure = keyof typeof messages
type Retry = { available: () => boolean; run: () => void }
export type OperationFailure = { title: string; retry?: Retry; dismiss?: () => void }

export function showOperationFailure(
  failure: Failure,
  retry?: (() => void) | Retry,
  {
    tryAgain,
    onVisibility,
  }: {
    tryAgain?: boolean
    onVisibility?: (visibility: ToastVisibility) => void
  } = {},
): OperationFailure {
  if (failure === "unconfirmed" || failure === "unconfirmedPayment") retry = undefined
  const attempt = typeof retry === "function" ? { available: () => true, run: retry } : retry
  let used = false
  const available = () => !used && !!attempt?.available()
  const action = attempt && {
    label: "operation.retry",
    available,
    run() {
      if (!available()) return
      used = true
      remove?.()
      attempt.run()
    },
  }
  const title = messages[failure]
  const remove = showToast({
    kind: "error",
    title,
    detail: tryAgain && !retry ? "Try again." : undefined,
    action,
    onVisibility,
  })
  return { title, retry: action, dismiss: remove }
}

export function inlineOperationFailure({ title, retry }: OperationFailure) {
  return h(
    "div",
    { className: "operation-inline" },
    noticeIcon("error"),
    h("span", { role: "alert", title }, title),
    retry?.available() &&
      h(
        "button",
        { type: "button", className: "operation-retry", onclick: retry.run },
        "operation.retry",
      ),
  )
}
