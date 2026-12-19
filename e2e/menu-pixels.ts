// Linux WebKit can return an earlier computed style for one tick as the compositor finishes a fade.
// Keep the screencast independent of those styles and identify each paint by its recorder frame.
import type { Page } from "@playwright/test"

import type { Frame, Recorder } from "./motion-recorder"

export async function captureMenuPaints(page: Page) {
  const pictures: Buffer[] = []
  const viewport = await page.evaluate(() => {
    const marker = document.createElement("canvas")
    marker.width = 120
    marker.height = 10
    marker.style.cssText =
      "position:fixed;top:0;left:0;width:120px;height:10px;z-index:2147483647;pointer-events:none"
    marker.setAttribute("aria-hidden", "true")
    document.body.append(marker)
    const context = marker.getContext("2d")!
    const motion = (window as unknown as Recorder).motion
    motion.markFrame = (number) => {
      for (let bit = 0; bit < 12; bit++) {
        context.fillStyle = (number >> bit) & 1 ? "white" : "black"
        context.fillRect(bit * 10, 0, 10, 10)
      }
    }
    motion.removeMarker = () => {
      marker.remove()
      delete motion.markFrame
      delete motion.removeMarker
    }
    return { width: innerWidth, height: innerHeight }
  })
  await page.screencast.start({
    size: page.viewportSize()!,
    onFrame: (frame) => {
      pictures.push(frame.data)
    },
  })
  return async () => {
    try {
      await page.screencast.stop()
      return Object.assign(pictures, { viewport })
    } finally {
      await page.evaluate(() => (window as unknown as Recorder).motion.removeMarker?.())
    }
  }
}

export async function verifyTerminalPaint(
  page: Page,
  frames: Frame[],
  heading: string,
  pictures: Buffer[] & { viewport?: { width: number; height: number } },
): Promise<Frame | undefined> {
  const last = frames.length - 1
  const viewport = pictures.viewport
  if (!pictures.length || !viewport || viewport.width < 120 || viewport.height < 10 || last >= 4095)
    return
  const dip = frames.findIndex(
    (f, i) =>
      i > 0 &&
      f.heads[0] === heading &&
      !f.opening &&
      f.fadeTime !== null &&
      frames[i - 1]!.fadeTime !== null &&
      f.fadeTime >= frames[i - 1]!.fadeTime! &&
      f.animation === frames[i - 1]!.animation &&
      frames[i - 1]!.opacity - f.opacity > 0.5 / 255 &&
      frames[i + 1]?.opacity === 1 &&
      frames[i + 1]?.filter === "none",
  )
  if (dip < 1 || last <= dip + 1) return
  const prior = frames.slice(0, dip)
  const peak = prior.reduce(
    (best, frame, index) =>
      frame.heads[0] === heading && (best < 0 || frame.opacity >= prior[best]!.opacity)
        ? index
        : best,
    -1,
  )
  if (peak < 0 || prior[peak]!.opening) return
  if (
    frames
      .slice(dip + 1)
      .some((f) => f.opacity !== 1 || f.filter !== "none" || f.heads[0] !== heading)
  )
    return

  const matches = await page.evaluate(
    async ({ sources, viewport, peak, dip, last }) => {
      const canvas = document.createElement("canvas")
      const context = canvas.getContext("2d", { willReadFrequently: true })!
      const seen = new Set<number>()
      let before: Uint32Array | undefined, after: Uint32Array | undefined
      let previous = 0
      let width = 0,
        height = 0
      for (const source of sources) {
        const image = new Image()
        image.src = "data:image/jpeg;base64," + source
        await image.decode()
        if (width && (width !== image.width || height !== image.height)) return false
        width = image.width
        height = image.height
        if (canvas.width !== image.width || canvas.height !== image.height) {
          canvas.width = image.width
          canvas.height = image.height
        }
        context.drawImage(image, 0, 0)
        // The trace and the recorder can share a downscaled, edge-to-edge JPEG.
        const scaleX = width / viewport.width
        const scaleY = height / viewport.height
        // Allow integer dimension rounding, but reject a different aspect ratio or unreadable bits.
        const scale = Math.max(scaleX, scaleY)
        if (
          Math.abs(width - viewport.width * scale) > 2 ||
          Math.abs(height - viewport.height * scale) > 2 ||
          Math.min(scaleX, scaleY) * 10 < 2
        )
          return false
        const markerWidth = 120 * scaleX
        const label = context.getImageData(
          0,
          Math.floor(5 * scaleY),
          Math.ceil(markerWidth),
          1,
        ).data
        let frame = 0
        for (let bit = 0; bit < 12; bit++) {
          const x = Math.floor((bit * 10 + 5) * scaleX)
          if (label[x * 4]! > 128) frame |= 1 << bit
        }
        if (frame < peak || frame > last) {
          if (seen.size) return false
          continue
        }
        if (frame < previous) return false
        previous = frame
        seen.add(frame)
        // Omit only the JPEG blocks occupied by the frame number in the fixed header.
        context.clearRect(
          0,
          0,
          Math.ceil(markerWidth / 16) * 16,
          Math.ceil((10 * scaleY) / 16) * 16,
        )
        const pixels = new Uint32Array(
          context.getImageData(0, 0, image.width, image.height).data.buffer,
        )
        const reference = frame <= dip ? (before ??= pixels) : (after ??= pixels)
        if (!pixels.every((value, i) => value === reference[i])) return false
      }
      return seen.size === last - peak + 1
    },
    {
      viewport,
      sources: pictures.map((p) => p.toString("base64")),
      peak: peak + 1,
      dip: dip + 1,
      last: last + 1,
    },
  )
  if (matches) return frames[dip]
}
