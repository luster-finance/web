import { waitingForSnapshot } from "./route-motion"

// During snapshot capture Chromium can dispatch an entire trusted pointer gesture to <html>.
// Recognize only a tap that began and ended over the same unchanged, persistent menu link.
export function trackCapturedMenuPress() {
  const events = new AbortController()
  const options = { capture: true, passive: true, signal: events.signal }
  let tap: {
    id: number
    link: HTMLAnchorElement
    href: string
    x: number
    y: number
    time: number
    released: boolean
  } | null = null

  const clear = () => {
    tap = null
  }
  const ordinary = (e: MouseEvent) =>
    e.isTrusted && !e.button && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey
  const inside = (link: HTMLAnchorElement, e: MouseEvent) => {
    const box = link.getBoundingClientRect()
    return (
      e.clientX >= box.left &&
      e.clientX < box.right &&
      e.clientY >= box.top &&
      e.clientY < box.bottom
    )
  }
  document.addEventListener(
    "pointerdown",
    (e) => {
      clear()
      if (
        !waitingForSnapshot() ||
        e.target !== document.documentElement ||
        !e.isPrimary ||
        !ordinary(e)
      )
        return
      for (const link of document.querySelectorAll<HTMLAnchorElement>("#main-navigation a[href]")) {
        if (inside(link, e)) {
          tap = {
            id: e.pointerId,
            link,
            href: link.href,
            x: e.clientX,
            y: e.clientY,
            time: e.timeStamp,
            released: false,
          }
          break
        }
      }
    },
    options,
  )
  const moved = (e: MouseEvent) => tap && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 8
  document.addEventListener(
    "pointermove",
    (e) => {
      if (tap && (e.pointerId !== tap.id || moved(e))) clear()
    },
    options,
  )
  document.addEventListener(
    "pointerup",
    (e) => {
      if (!tap) return
      if (e.pointerId !== tap.id || !ordinary(e) || moved(e) || !inside(tap.link, e)) return clear()
      tap.released = true
    },
    options,
  )
  for (const event of ["pointercancel", "scroll", "contextmenu", "dragstart"])
    document.addEventListener(event, clear, options)

  return {
    linkFor(e: MouseEvent) {
      const press = tap
      clear()
      if (
        !press?.released ||
        e.target !== document.documentElement ||
        !ordinary(e) ||
        e.detail === 0 ||
        e.timeStamp - press.time >= 500 ||
        (e instanceof PointerEvent && e.pointerId !== press.id) ||
        !press.link.isConnected ||
        !press.link.closest("#main-navigation") ||
        press.link.href !== press.href
      )
        return null
      return inside(press.link, e) ? press.link : null
    },
    dispose: () => events.abort(),
  }
}
