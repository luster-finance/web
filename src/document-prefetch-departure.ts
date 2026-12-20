import { whenDocumentResumes } from "./document-resume"

export const prefetchResumedEvent = "luster-document-prefetch-resumed"
let departure: AbortController | undefined

export function documentPrefetchMayStart() {
  return departure === undefined
}

function resume(token: AbortController) {
  if (departure !== token) return
  departure = undefined
  token.abort()
  window.dispatchEvent(new Event(prefetchResumedEvent))
}

function beginDeparture() {
  const previous = departure
  const token = new AbortController()
  departure = token
  previous?.abort()
  // WebKit can retain the old document after a failed or empty response.
  window.setTimeout(() =>
    whenDocumentResumes(
      () => departure === token && !token.signal.aborted,
      () => resume(token),
    ),
  )
  return token
}

if (typeof window !== "undefined" && navigator.vendor === "Apple Computer, Inc.") {
  window.addEventListener("pagehide", () => departure?.abort())
  window.addEventListener("pageshow", (event) => {
    if (event.persisted && departure) resume(departure)
  })
  for (const event of ["pointerdown", "keydown", "wheel"])
    window.addEventListener(
      event,
      (event) => {
        if (event.isTrusted && departure) resume(departure)
      },
      { passive: true },
    )
  window.addEventListener("beforeunload", () => {
    if (location.pathname === "/market") beginDeparture()
  })
}
