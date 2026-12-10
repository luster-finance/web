const key = "luster_analytics"
const changed = "luster:analytics-consent"
export type Choice = "granted" | "denied"
const revoked = "luster:analytics:revoked"
let blocked = false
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
    if (blocked || localStorage.getItem(revoked) !== null) return "denied"
    const saved = savedChoice()
    return saved === "granted" || saved === "denied" ? saved : null
  } catch {
    return null
  }
}
export function setChoice(next: Choice) {
  // The cookie may still contain an old grant if its setter silently stops working.
  // Store only a denial here. A grant always requires a verified cookie write.
  blocked = true
  if (next === "denied") {
    try {
      localStorage.setItem(revoked, "1")
    } catch {
      /* Cookie and cross-tab notification still apply. */
    }
  }
  let saved = false
  try {
    document.cookie =
      key +
      "=" +
      next +
      "; Path=/; Max-Age=31536000; SameSite=Lax" +
      (location.protocol === "https:" ? "; Secure" : "")
    saved = savedChoice() === next
    if (saved && next === "granted") {
      localStorage.removeItem(revoked)
      blocked = localStorage.getItem(revoked) !== null
      saved = !blocked
    }
    if (next === "denied" && !saved) saved = localStorage.getItem(revoked) !== null
  } catch {
    saved = false
  }
  window.dispatchEvent(new Event(changed))
  channel?.postMessage(saved && next === "granted" ? "granted" : "denied")
  return saved
}
export const analyticsConsent = {
  granted: () => choice() === "granted",
  subscribe(this: void, notify: () => void) {
    try {
      channel ??= new BroadcastChannel(changed)
    } catch {
      /* Restricted browser context. */
    }
    const receive = ({ data }: MessageEvent) => {
      blocked = data !== "granted"
      notify()
    }
    const storage = (event: StorageEvent) => {
      if (event.key !== revoked && event.key !== null) return
      blocked = localStorage.getItem(revoked) !== null
      notify()
    }
    channel?.addEventListener("message", receive)
    window.addEventListener("storage", storage)
    window.addEventListener(changed, notify)
    window.addEventListener("pageshow", notify)
    document.addEventListener("visibilitychange", notify)
    return () => {
      channel?.removeEventListener("message", receive)
      window.removeEventListener("storage", storage)
      window.removeEventListener(changed, notify)
      window.removeEventListener("pageshow", notify)
      document.removeEventListener("visibilitychange", notify)
    }
  },
}
