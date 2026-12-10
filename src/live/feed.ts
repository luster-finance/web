// The page's one connection to the live feed (GET /api/live/stream, the indexer's SSE passed through by the
// Worker). Pages read a snapshot, call `watch(cursor)` with its cursor and refetch what they show when a change
// arrives. The feed resumes by itself:
//   - a dropped connection reconnects with `Last-Event-ID` (EventSource does this) and replays what was missed;
//   - a refused connection (the indexer is catching up) is reopened with backoff at the last consumed cursor;
//   - `reset` (the cursor left the indexer's replay window, or the indexer restarted) reopens at the tail and
//     tells every listener to take a new snapshot.
import type { LiveChange } from "../market/types"

type Listener = (change: LiveChange) => void
const listeners = new Set<Listener>()
const statusListeners = new Set<(connected: boolean) => void>()
let source: EventSource | null = null
let last: number | null = null
let connected = false
let retry: ReturnType<typeof setTimeout> | undefined
let delay = 1000
let resetPending = false

function emit(change: LiveChange) {
  for (const listener of listeners) listener(change)
}
function setConnected(next: boolean) {
  if (connected === next) return
  connected = next
  for (const listener of statusListeners) listener(connected)
}

function open(cursor: number | null) {
  clearTimeout(retry)
  source?.close()
  const stream = new EventSource("/api/live/stream" + (cursor == null ? "" : `?cursor=${cursor}`))
  source = stream
  const change = (action: "update" | "rollback") => (event: MessageEvent<string>) => {
    if (source !== stream) return
    let keys: Record<string, unknown> = {}
    try {
      const data = JSON.parse(event.data)
      if (typeof data?.cursor === "number") last = data.cursor
      keys = data?.keys ?? {}
    } catch {}
    emit({ cursor: last, action, kinds: action === "update" ? Object.keys(keys) : [] })
  }
  stream.addEventListener("open", () => {
    if (source !== stream) return
    delay = 1000
    setConnected(true)
    if (resetPending) {
      resetPending = false
      emit({ cursor: last, action: "reset", kinds: [] })
    }
  })
  stream.addEventListener("update", change("update"))
  stream.addEventListener("rollback", change("rollback"))
  stream.addEventListener("reset", () => {
    if (source !== stream) return
    // Listen from the tail first, then have the pages re-read: nothing committed in between is missed.
    last = null
    resetPending = true
    setConnected(false)
    open(null)
  })
  stream.addEventListener("error", () => {
    if (stream !== source) return
    setConnected(false)
    if (stream.readyState !== EventSource.CLOSED) return
    retry = setTimeout(() => {
      open(last)
      // A confirmed trade may reach the index after the receipt's immediate read.
      // While the stream refuses connections, its backed-off retries also refresh visible data.
      emit({ cursor: last, action: "refetch", kinds: [] })
    }, delay)
    delay = Math.min(delay * 2, 15_000)
  })
}

/** Starts the feed at a snapshot's cursor. Later calls keep the open feed: its position is already newer. */
export function watch(cursor: number) {
  if (source || typeof EventSource === "undefined") return
  last = cursor
  open(cursor)
}
export function onLive(listener: Listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
/** Calls back now and on every change of the connection state. */
export function onLiveStatus(listener: (connected: boolean) => void) {
  statusListeners.add(listener)
  listener(connected)
  return () => statusListeners.delete(listener)
}

/** Runs `task` once shortly after a burst of changes, so several frames of one block cause one refetch. */
export function soon(task: () => void, ms = 40) {
  let timer: ReturnType<typeof setTimeout> | undefined
  return () => {
    clearTimeout(timer)
    timer = setTimeout(task, ms)
  }
}
