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
