import { h } from "../ui"
import { openSheet, type Sheet } from "./sheet"

export type PackReveal = {
  readonly playing: boolean
  close(): void
  refresh(): void
}

type Handoff = {
  paint(progress: number): void
  remove(): void
}

const stalledAfter = 4000
// Frame numbers and positions come from the delivered LUS-98 finish.json.
const framesPerSecond = 24
const peakFrame = 95
const lastFrame = 112
const desktop = {
  crop: "4x5",
  size: [1080, 1350],
  pack: [224.7, 285.3, 630.5, 1014.2],
  peak: [543.2, 413],
} as const
const mobile = {
  crop: "9x16",
  size: [1080, 1920],
  pack: [335.4, 483.3, 413, 664.4],
  peak: [544.1, 567],
} as const

export function presentPackReveal({
  opening,
  stage,
  isCurrent,
  onOpeningDone,
  onResultClose,
  renderCard,
}: {
  opening: boolean
  stage: HTMLElement
  isCurrent: () => boolean
  onOpeningDone: () => void
  onResultClose: () => void
  renderCard: () => HTMLElement
}): PackReveal {
  let sheet: Sheet | undefined
  let restoreFocus = true
  function dismissResult() {
    restoreFocus = false
    sheet?.close()
  }
  function openResult(card: HTMLElement, stopOpening?: () => void) {
    // Keep this guard until the result closes, even after playback has finished.
    window.addEventListener("pagehide", dismissResult, { once: true })
    // The draw button is replaced while drawing. Restore only the current button.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    return openSheet(
      "Your coin",
      card,
      () => {
        window.removeEventListener("pagehide", dismissResult)
        stopOpening?.()
        if (restoreFocus && isCurrent()) onResultClose()
      },
      undefined,
      stopOpening ? "media" : "sheet",
    )
  }

  const motion = matchMedia("(prefers-reduced-motion: reduce)")
  if (!opening || motion.matches) {
    const result = (sheet = openResult(renderCard()))
    return {
      playing: false,
      close: dismissResult,
      refresh: () => refreshCard(result, renderCard, isCurrent),
    }
  }

  const media = matchMedia("(max-width: 767px)").matches ? mobile : desktop
  // Start loading the confirmed coin before the light reaches its peak.
  let pendingCard = renderCard()
  const [width, height] = media.size
  const [packX, packY, packWidth, packHeight] = media.pack
  const [lightX, lightY] = media.peak
  const video = h("video", {
    className: "opening-video",
    poster: `/gacha/lus-98/poster-${media.crop}.webp`,
    muted: true,
    defaultMuted: true,
    playsInline: true,
    preload: "auto",
    src: `/gacha/lus-98/opening-${media.crop}.mp4`,
  })
  video.setAttribute("aria-hidden", "true")
  const skip = h("button", { type: "button", className: "btn btn-secondary" }, "Show result")
  const frame = h("div", { className: "opening-frame" }, video)
  frame.style.aspectRatio = `${width} / ${height}`
  frame.style.setProperty("--opening-pack-width", String(packWidth / width))
  frame.style.setProperty("--opening-pack-x", `${((packX + packWidth / 2) * 100) / width}%`)
  frame.style.setProperty("--opening-pack-y", `${((packY + packHeight / 2) * 100) / height}%`)
  const layer = h("div", { className: "opening-playback" }, frame, skip)
  stage.append(layer)
  const stageBounds = stage.getBoundingClientRect()
  if (stageBounds.top < 0 || stageBounds.bottom > window.innerHeight)
    stage.scrollIntoView({ block: "center" })
  skip.focus({ preventScroll: true })

  const playback = new AbortController()
  const { signal } = playback
  let handoff: Handoff | undefined
  let watchdog: number
  let position = 0
  let nextFrame: number | undefined

  function finish(revealResult = true) {
    if (signal.aborted) return
    playback.abort()
    window.clearTimeout(watchdog)
    if (nextFrame !== undefined) video.cancelVideoFrameCallback(nextFrame)
    video.pause()
    layer.remove()
    video.removeAttribute("src")
    video.load()
    handoff?.remove()
    if (revealResult && !sheet && isCurrent() && stage.isConnected) sheet = openResult(pendingCard)
    onOpeningDone()
  }
  function close() {
    finish(false)
    dismissResult()
  }

  function progress(mediaTime: number) {
    // The MP4 timestamps are rounded to microseconds.
    const frameNumber = Math.floor(mediaTime * framesPerSecond + 0.0001)
    if (frameNumber < peakFrame) return
    if (!isCurrent() || !stage.isConnected) return close()
    if (frameNumber >= lastFrame) return finish()
    if (!sheet) {
      sheet = openResult(pendingCard, () => finish(false))
      const bounds = frame.getBoundingClientRect()
      const x = lightX / width
      const y = lightY / height
      handoff =
        media === desktop
          ? moveCoin(sheet, pendingCard, layer, bounds, x, y)
          : coverCard(sheet, pendingCard, video, bounds, x, y)
    }
    if (!handoff) return finish()
    try {
      handoff.paint((frameNumber - peakFrame) / (lastFrame - peakFrame))
    } catch {
      finish()
    }
  }
  const fallback = () => finish()
  function resetWatchdog() {
    window.clearTimeout(watchdog)
    watchdog = window.setTimeout(fallback, stalledAfter)
  }
  skip.addEventListener("click", fallback, { signal })
  video.addEventListener("loadeddata", () => video.classList.add("is-ready"), { signal })
  video.addEventListener("ended", fallback, { signal })
  video.addEventListener("error", fallback, { signal })
  const frameCallbacks = typeof video.requestVideoFrameCallback === "function"
  function onFrame(_now: number, info: VideoFrameCallbackMetadata) {
    if (signal.aborted) return
    progress(info.mediaTime)
    if (!signal.aborted) nextFrame = video.requestVideoFrameCallback(onFrame)
  }
  video.addEventListener(
    "timeupdate",
    () => {
      if (video.currentTime <= position) return
      position = video.currentTime
      resetWatchdog()
      if (!frameCallbacks) progress(position)
    },
    { signal },
  )
  motion.addEventListener("change", fallback, { signal })
  window.addEventListener("resize", fallback, { signal })
  window.addEventListener("pagehide", close, { signal })
  if (frameCallbacks) nextFrame = video.requestVideoFrameCallback(onFrame)
  resetWatchdog()
  void video.play().catch(fallback)

  return {
    get playing() {
      return !signal.aborted
    },
    close,
    refresh: () => {
      if (sheet) refreshCard(sheet, renderCard, isCurrent)
      else pendingCard = renderCard()
    },
  }
}

function coverCard(
  sheet: Sheet,
  card: HTMLElement,
  video: HTMLVideoElement,
  { width, height }: DOMRect,
  lightX: number,
  lightY: number,
): Handoff | undefined {
  const coin = card.querySelector(".result-img img")?.getBoundingClientRect()
  if (!coin) return
  // Paint the last few decoded frames over the modal without restarting the stage video.
  const density = Math.min(devicePixelRatio, 2)
  const canvas = h("canvas", {
    width: Math.round(width * density),
    height: Math.round(height * density),
  })
  const context = canvas.getContext("2d")
  if (!context) return
  const cover = h("div", { className: "opening-flash", ariaHidden: "true" }, canvas)
  sheet.dialog.append(cover)
  const bounds = cover.getBoundingClientRect()
  canvas.style.width = `${width}px`
  canvas.style.height = `${height}px`
  canvas.style.left = `${coin.x + coin.width / 2 - width * lightX - bounds.x}px`
  canvas.style.top = `${coin.y + coin.height / 2 - height * lightY - bounds.y}px`
  return {
    paint(progress) {
      context.drawImage(video, 0, 0, canvas.width, canvas.height)
      cover.style.opacity = String(1 - progress)
    },
    remove: () => cover.remove(),
  }
}

function moveCoin(
  { dialog, body }: Sheet,
  card: HTMLElement,
  layer: HTMLElement,
  frame: DOMRect,
  lightX: number,
  lightY: number,
): Handoff | undefined {
  const image = card.querySelector<HTMLImageElement>(".result-img img")
  if (!image) return
  const { x, y, width, height } = image.getBoundingClientRect()
  const offsetX = frame.x + frame.width * lightX - (x + width / 2)
  const offsetY = frame.y + frame.height * lightY - (y + height / 2)
  const coin = h("img", {
    className: "opening-coin",
    src: image.src,
    alt: "",
    ariaHidden: "true",
  })
  Object.assign(coin.style, {
    left: `${x}px`,
    top: `${y}px`,
    width: `${width}px`,
    height: `${height}px`,
  })
  dialog.classList.add("opening-desktop")
  dialog.append(coin)
  body.inert = true
  return {
    paint(progress) {
      const remaining = (1 - progress) ** 3
      coin.style.transform = `translate(${offsetX * remaining}px, ${offsetY * remaining}px)`
      coin.style.opacity = String(1 - 0.35 * remaining)
      dialog.style.setProperty("--opening-progress", String(progress))
      layer.style.opacity = String(Math.min(1, (1 - progress) * 2))
    },
    remove() {
      coin.remove()
      body.inert = false
      dialog.classList.remove("opening-desktop")
      dialog.style.removeProperty("--opening-progress")
    },
  }
}

function refreshCard(sheet: Sheet, renderCard: () => HTMLElement, isCurrent: () => boolean) {
  if (!sheet.isOpen || !isCurrent()) return
  const current = sheet.body.querySelector(".result-card")
  if (!current) return
  const card = renderCard()
  const proof = card.querySelector<HTMLDetailsElement>("details.proof")
  if (proof && current.querySelector("details.proof[open]")) proof.open = true
  current.replaceWith(card)
}
