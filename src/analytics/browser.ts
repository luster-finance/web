import {
  type EventName,
  type Mode,
  type Operation,
  type Params,
  type Screen,
  payload,
  validId,
} from "./events"

type Hit = { name: EventName; params: Record<string, string>; screen: Screen }
type Transport = { send: (hit: Hit) => void; close(): void }
type Session = { send: Transport["send"]; last: Screen | null; path: string | null }
let currentSession: Session | undefined
// Opens the tag frame for every page view. There is no consent step: the site measures with Google Analytics.
export function bindAnalytics(id: unknown, open: (id: string) => Transport) {
  if (!validId(id)) return
  try {
    const channel = open(id)
    const session: Session = { send: channel.send, last: null, path: null }
    currentSession = session
    const marker = document.querySelector<HTMLElement>("[data-analytics-screen]")?.dataset
    const screen = marker?.analyticsScreen
    if (screen === "market" || screen === "profile" || screen === "trade_demo")
      view(screen, marker?.analyticsPath)
    return () => {
      if (currentSession === session) currentSession = undefined
      channel.close()
    }
  } catch {
    currentSession = undefined
  }
}
const loginKey = "luster:analytics:login"
/** For a login that reloads the page. The next page view sends it, because this page can close before the tag does. */
export function countLoginAfterReload() {
  try {
    if (currentSession) sessionStorage.setItem(loginKey, "1")
  } catch {
    /* Measurement is best effort. */
  }
}
export function view(screen: Screen | null, path: string | null = null) {
  try {
    const session = currentSession
    if (!session || (session.last === screen && session.path === path)) return
    session.last = screen
    session.path = path
    if (!screen) return
    emit("page_view", { screen_name: screen })
    if (sessionStorage.getItem(loginKey) === null) return
    sessionStorage.removeItem(loginKey)
    emit("login", {})
  } catch {
    /* Measurement cannot interrupt navigation. */
  }
}
export function emit<N extends EventName>(name: N, params: Params<N>) {
  try {
    const session = currentSession
    const clean = session?.last && payload(name, params)
    if (session?.last && clean) session.send({ name, params: clean, screen: session.last })
  } catch {
    /* Measurement is best effort. */
  }
}

function finish(operation: Operation, mode: Mode) {
  if (operation === "cancel" || operation === "delist") {
    if (mode === "on_chain") emit("operation_cancel", { operation, transaction_mode: mode })
  } else emit("operation_complete", { operation, transaction_mode: mode })
}
// A demo confirmation or login callback belongs to this page's tag session and can run only once.
export function onceThisSession(callback: () => void) {
  const session = currentSession
  let pending = !!session
  return () => {
    if (!pending || session !== currentSession) return
    pending = false
    callback()
  }
}
export function startOperation(operation: Operation, mode: Mode) {
  emit("operation_start", { operation, transaction_mode: mode })
  return onceThisSession(() => finish(operation, mode))
}

const receiptsKey = "luster:analytics:pending"
const day = 86_400_000
type Pending = { hash: string; until: number }
// Keep only incomplete UI requests started in a tag session. Hashes never enter a hit. One origin-wide lock
// makes claiming a receipt atomic across tabs and serializes a fast confirmation after signing.
export function receipt(stage: "remember" | "confirm", operation: Operation, localId: string) {
  const session = currentSession
  if (!session) return
  void navigator.locks
    ?.request(receiptsKey, async () => {
      const bytes = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(operation + ":" + localId),
      )
      const hash = Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join(
        "",
      )
      if (session !== currentSession) return
      const records: Pending[] = JSON.parse(localStorage.getItem(receiptsKey) ?? "[]")
      const now = Date.now()
      const current = records.filter((r) => r.until > now)
      const exists = current.some((r) => r.hash === hash)
      if (stage === "remember" && !exists) current.push({ hash, until: now + day })
      const next = stage === "confirm" ? current.filter((r) => r.hash !== hash) : current
      if (next.length) localStorage.setItem(receiptsKey, JSON.stringify(next.slice(-100)))
      else localStorage.removeItem(receiptsKey)
      if (stage === "confirm" && exists) finish(operation, "on_chain")
    })
    .catch(() => {})
}
