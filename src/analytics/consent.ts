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
function saveCookie(next: Choice) {
  try {
    document.cookie =
      key +
      "=" +
      next +
      "; Path=/; Max-Age=31536000; SameSite=Lax" +
      (location.protocol === "https:" ? "; Secure" : "")
    return savedChoice() === next
  } catch {
    return false
  }
}
function saveDenial() {
  let veto = false
  try {
    localStorage.setItem(revoked, "1")
    veto = localStorage.getItem(revoked) === "1"
  } catch {
    /* A verified denial cookie also persists the choice. */
  }
  return saveCookie("denied") || veto
}
function saveGrant() {
  // Revoke any old cookie before lifting its veto. Write the grant as the last step.
  if (!saveCookie("denied")) return false
  try {
    localStorage.removeItem(revoked)
    if (localStorage.getItem(revoked) !== null) return false
  } catch {
    return false
  }
  return saveCookie("granted")
}
export function setChoice(next: Choice) {
  blocked = true
  const saved = next === "granted" ? saveGrant() : saveDenial()
  if (next === "granted") {
    if (saved) blocked = false
    else saveDenial()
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
      blocked = event.newValue !== null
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
