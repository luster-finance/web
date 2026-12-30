import { showToast } from "./toast"
import { short } from "./ui"
import type { WalletConnection } from "./wallet-access"

const messages = {
  login: "Couldn’t sign in.",
  logout: "Couldn’t sign out.",
} as const

export function showOperationFailure(failure: keyof typeof messages, retry?: () => void) {
  let used = false
  const remove = showToast({
    kind: "error",
    title: messages[failure],
    action: retry && {
      label: "operation.retry",
      run() {
        if (used) return
        used = true
        remove?.()
        retry()
      },
    },
  })
  return remove
}

export function showWalletConnectionFailure(
  result: WalletConnection,
  { address, purchase, retry }: { address?: string; purchase?: boolean; retry: () => void },
) {
  if (result === "connected" || result === "cancelled") return
  const mismatch = result === "mismatch"
  const close = showToast({
    kind: "error",
    title: mismatch ? "A different wallet is connected." : "Couldn’t connect your wallet.",
    detail: mismatch
      ? address
        ? `Switch to ${short(address)} in your wallet, then try again.`
        : "Switch to the wallet you signed in with, then try again."
      : purchase
        ? "You weren’t charged for the draw."
        : undefined,
    action: {
      label: "operation.retry",
      run() {
        close?.()
        retry()
      },
    },
  })
  return close
}
