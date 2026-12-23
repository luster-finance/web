import { showToast } from "./toast"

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
}
