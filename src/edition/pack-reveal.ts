import { h } from "../ui"
import { openSheet, type Sheet } from "./sheet"

export type PackReveal = {
  readonly playing: boolean
  close(): void
  refresh(): void
}

const stalledAfter = 4000
// The existing review footage flashes just before its own card appears.
const cutAt = 2.5
const fadeDuration = 300
const source = "/gacha/opening-9x16.mp4"
const desktop = { ratio: 4 / 5, packCenter: "51.9%", lightY: 0.304 }
const mobile = { ratio: 9 / 16, packCenter: "51.3%", lightY: 0.246 }

export function presentPackReveal({
  opening,
  stage,
  isCurrent,
  onOpeningDone,
  renderCard,
}: {
  opening: boolean
  stage: HTMLElement
  isCurrent: () => boolean
  onOpeningDone: () => void
  renderCard: () => HTMLElement
}): PackReveal {
  const motion = matchMedia("(prefers-reduced-motion: reduce)")
  if (!opening || motion.matches) {
    const sheet = openSheet("Your coin", renderCard())
    return {
      playing: false,
      close: () => sheet.close(),
      refresh: () => refreshCard(sheet, renderCard, isCurrent),
    }
  }

  const media = matchMedia("(max-width: 767px)").matches ? mobile : desktop
  const video = h("video", {
    className: "opening-video",
    poster: "/gacha/pack.webp",
    muted: true,
    defaultMuted: true,
    playsInline: true,
    preload: "auto",
    src: source,
  })
  video.setAttribute("aria-hidden", "true")
  const skip = h("button", { type: "button", className: "btn btn-secondary" }, "Show result")
  const frame = h("div", { className: "opening-frame" }, video)
  frame.style.aspectRatio = String(media.ratio)
  const layer = h("div", { className: "opening-playback" }, frame, skip)
  layer.style.setProperty("--opening-pack-center", media.packCenter)
  stage.append(layer)
  const stageBounds = stage.getBoundingClientRect()
  if (stageBounds.top < 0 || stageBounds.bottom > window.innerHeight)
    stage.scrollIntoView({ block: "center" })
  skip.focus({ preventScroll: true })

  const playback = new AbortController()
  const { signal } = playback
  let sheet: Sheet | undefined
  let watchdog: number
  let position = 0
  let nextFrame: number | undefined

  function releaseMedia() {
    layer.remove()
    video.removeAttribute("src")
    video.load()
  }
  function stopPlayback() {
    if (signal.aborted) return
    playback.abort()
    window.clearTimeout(watchdog)
    if (nextFrame !== undefined) video.cancelVideoFrameCallback(nextFrame)
    video.pause()
  }
  function close() {
    if (!signal.aborted) {
      stopPlayback()
      releaseMedia()
      onOpeningDone()
    }
    sheet?.close()
  }

  function showResult(fade: boolean) {
    if (signal.aborted) return
    if (!isCurrent() || !stage.isConnected) return close()
    stopPlayback()
    const peak = fade ? capturePeak(video, media.ratio) : null
    releaseMedia()
    const card = renderCard()
    sheet = openSheet("Your coin", card)
    if (peak) fadeToCard(sheet, card, peak, media.lightY)
    onOpeningDone()
  }
  const finish = () => showResult(false)
  function resetWatchdog() {
    window.clearTimeout(watchdog)
    watchdog = window.setTimeout(finish, stalledAfter)
  }
  skip.addEventListener("click", finish, { signal })
  video.addEventListener("loadeddata", () => video.classList.add("is-ready"), { signal })
  video.addEventListener("ended", finish, { signal })
  video.addEventListener("error", finish, { signal })
  const frameCallbacks = typeof video.requestVideoFrameCallback === "function"
  function onFrame(_now: number, info: VideoFrameCallbackMetadata) {
    if (signal.aborted) return
    if (info.mediaTime >= cutAt) showResult(true)
    else nextFrame = video.requestVideoFrameCallback(onFrame)
  }
  video.addEventListener(
    "timeupdate",
    () => {
      if (video.currentTime <= position) return
      position = video.currentTime
      if (!frameCallbacks && position >= cutAt) return showResult(true)
      resetWatchdog()
    },
    { signal },
  )
  motion.addEventListener("change", finish, { signal })
  window.addEventListener("pagehide", close, { signal })
  if (frameCallbacks) nextFrame = video.requestVideoFrameCallback(onFrame)
  resetWatchdog()
  void video.play().catch(finish)

  return {
    get playing() {
      return !signal.aborted
    },
    close,
    refresh: () => {
      if (sheet) refreshCard(sheet, renderCard, isCurrent)
    },
  }
}

function capturePeak(video: HTMLVideoElement, ratio: number) {
  if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return null
  const width = video.videoWidth
  const height = Math.min(video.videoHeight, Math.round(width / ratio))
  const top = (video.videoHeight - height) / 2
  const peak = h("canvas", { width, height })
  const context = peak.getContext("2d")
  if (!context) return null
  try {
    context.drawImage(video, 0, top, width, height, 0, 0, width, height)
  } catch {
    return null
  }
  return peak
}

function fadeToCard(sheet: Sheet, card: HTMLElement, peak: HTMLCanvasElement, lightY: number) {
  const coin = card.querySelector(".result-img img")?.getBoundingClientRect()
  if (!coin) return
  const flash = h("div", { className: "opening-flash" }, peak)
  flash.setAttribute("aria-hidden", "true")
  sheet.dialog.append(flash)
  const frame = peak.getBoundingClientRect()
  const cover = flash.getBoundingClientRect()
  peak.style.left = `${coin.x + coin.width / 2 - frame.width / 2 - cover.x}px`
  peak.style.top = `${coin.y + coin.height / 2 - frame.height * lightY - cover.y}px`
  const animation = flash.animate([{ opacity: 1 }, { opacity: 0 }], {
    duration: fadeDuration,
    fill: "forwards",
  })
  const remove = () => flash.remove()
  void animation.finished.then(remove, remove)
}

function refreshCard(sheet: Sheet, renderCard: () => HTMLElement, isCurrent: () => boolean) {
  if (!sheet.dialog.open || !isCurrent()) return
  const current = sheet.body.querySelector(".result-card")
  if (!current) return
  const card = renderCard()
  const proof = card.querySelector<HTMLDetailsElement>("details.proof")
  if (proof && current.querySelector("details.proof[open]")) proof.open = true
  current.replaceWith(card)
}
