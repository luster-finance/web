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
export type ConsentSource = { granted(): boolean; subscribe(update: () => void): () => void }
type Session = { send: Transport["send"]; granted(): boolean; last: Screen | null }
let currentSession: Session | undefined
export function bindConsent(
  id: unknown,
  source: ConsentSource | null,
  open: (id: string) => Transport,
) {
  if (!source || !validId(id)) return
  let channel: Transport | undefined
  const stop = () => {
    if (!channel) return
    currentSession = undefined
    channel.close()
    channel = undefined
  }
  const update = () => {
    try {
      if (!source.granted()) {
        stop()
        try {
          localStorage.removeItem(receiptsKey)
        } catch {
          /* Storage may be unavailable. */
        }
        return
      }
      if (channel) return
      channel = open(id)
      currentSession = {
        send: channel.send,
        granted: () => source.granted(),
        last: null,
      }
      const screen =
        document.querySelector<HTMLElement>("[data-analytics-screen]")?.dataset.analyticsScreen
      if (screen === "market" || screen === "profile" || screen === "trade_demo") view(screen)
    } catch {
      stop()
    }
  }
  const unsubscribe = source.subscribe(update)
  update()
  return () => {
    unsubscribe()
    stop()
  }
}
function active() {
  const session = currentSession
  return session?.granted() ? session : undefined
}
export function view(screen: Screen | null) {
  try {
    const session = active()
    if (!session || session.last === screen) return
    session.last = screen
    if (screen) emit("page_view", { screen_name: screen })
  } catch {
    /* Measurement cannot interrupt navigation. */
  }
}
export function emit<N extends EventName>(name: N, params: Params<N>) {
  try {
    const session = active()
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
// A demo confirmation or login callback belongs to this consent grant and can run only once.
export function onceDuringConsent(callback: () => void) {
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
  return onceDuringConsent(() => finish(operation, mode))
}

const receiptsKey = "luster:analytics:pending"
const day = 86_400_000
type Pending = { hash: string; until: number }
// Keep only consented, incomplete UI requests. Hashes never enter a hit. One origin-wide lock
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
      if (session !== active()) return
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
