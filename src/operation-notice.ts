import { showToast } from "./toast"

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
export function showOperationFailure(failure: Failure, retry?: () => void, tryAgain = false) {
  if (failure === "unconfirmed" || failure === "unconfirmedPayment") retry = undefined
  showToast({
    kind: "error",
    title: messages[failure],
    detail: tryAgain && !retry ? "Try again." : undefined,
    action: retry && {
      label: document.documentElement.lang === "en" ? "Retry" : "Try once more",
      run: retry,
    },
  })
}
