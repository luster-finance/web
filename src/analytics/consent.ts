const key = "luster_analytics"
const changed = "luster:analytics-consent"
export type Choice = "granted" | "denied"
let failedWrite = false
let channel: BroadcastChannel | undefined
function savedChoice() {
  const values = document.cookie
    .split(";")
    .map((c) => c.trim())
    .filter((c) => c.startsWith(key + "="))
  return values.length === 1 ? values[0].slice(key.length + 1) : null
}
export function choice(): Choice | null {
  try {
    const saved = !failedWrite && savedChoice()
    return saved === "granted" || saved === "denied" ? saved : null
  } catch {
    return null
  }
}
export function setChoice(next: Choice) {
  try {
    document.cookie =
      key +
      "=" +
      next +
      "; Path=/; Max-Age=31536000; SameSite=Lax" +
      (location.protocol === "https:" ? "; Secure" : "")
    failedWrite = savedChoice() !== next
  } catch {
    failedWrite = true
  }
  window.dispatchEvent(new Event(changed))
  channel?.postMessage(null)
  return !failedWrite
}
export const analyticsConsent = {
  granted: () => choice() === "granted",
  subscribe(this: void, notify: () => void) {
    try {
      channel ??= new BroadcastChannel(changed)
    } catch {
      /* Restricted browser context. */
    }
    channel?.addEventListener("message", notify)
    window.addEventListener(changed, notify)
    window.addEventListener("pageshow", notify)
    document.addEventListener("visibilitychange", notify)
    return () => {
      channel?.removeEventListener("message", notify)
      window.removeEventListener(changed, notify)
      window.removeEventListener("pageshow", notify)
      document.removeEventListener("visibilitychange", notify)
    }
  },
}
