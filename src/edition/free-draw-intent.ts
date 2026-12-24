import { packSpeaker, type PackSpeaker } from "./pack-opening/audio-context"

let primed: PackSpeaker | undefined
let expiry: ReturnType<typeof setTimeout> | undefined

export function takeLinkedDrawAudio() {
  clearTimeout(expiry)
  const speaker = primed
  primed = undefined
  return speaker
}

export function restLinkedDrawAudio() {
  takeLinkedDrawAudio()?.rest()
}

export function clearLinkedDrawIntent() {
  try {
    sessionStorage.removeItem("luster-open-free")
  } catch {}
  restLinkedDrawAudio()
}

export function primeLinkedDrawAudio() {
  primed ??= packSpeaker()
  primed.activate()
  clearTimeout(expiry)
  expiry = setTimeout(restLinkedDrawAudio, 30_000)
}

// A coin document can receive a click before the wallet shell mounts. Both entry
// points own the same listener so one click creates exactly one Gacha intent.
export function installFreeDrawIntent() {
  const doc = document as Document & { stopFreeDraw?: () => void }
  if (doc.stopFreeDraw) return doc.stopFreeDraw
  const requestDraw = (event: MouseEvent) => {
    const link =
      event.target instanceof Element &&
      event.target.closest<HTMLAnchorElement>("a[data-free-draw]")
    if (
      !link ||
      event.defaultPrevented ||
      event.button ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return
    try {
      sessionStorage.setItem(
        "luster-open-free",
        JSON.stringify({
          at: Date.now(),
          source: location.pathname,
          target: link.href,
        }),
      )
      document.dispatchEvent(new Event("luster-draw-intent"))
    } catch {}
  }
  document.addEventListener("click", requestDraw)
  doc.stopFreeDraw = () => {
    document.removeEventListener("click", requestDraw)
    delete doc.stopFreeDraw
  }
  return doc.stopFreeDraw
}

export const freeDrawIntentScript = `(${installFreeDrawIntent.toString()})();`
