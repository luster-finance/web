// Pictures of each frame of a fade, independent of the computed styles. A marker names the recorder frame in each paint.
import type { Page } from "@playwright/test"

import { findDrop, judgeDrop, type Paint, type Picture, type Recording } from "./fade-paint"
import type { Recorder } from "./motion-recorder"

export type Pictures = { jpegs: Buffer[]; viewport: { width: number; height: number } }

export async function captureFadePaints(page: Page) {
  const jpegs: Buffer[] = []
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
      jpegs.push(frame.data)
    },
  })
  return async (): Promise<Pictures> => {
    try {
      await page.screencast.stop()
      return { jpegs, viewport }
    } finally {
      await page.evaluate(() => (window as unknown as Recorder).motion.removeMarker?.())
    }
  }
}

// The pictures of these recorder frames. The trace and the recorder can share a downscaled, edge-to-edge JPEG.
async function decode(page: Page, { jpegs, viewport }: Pictures, wanted: number[]) {
  const { background, pictures } = await page.evaluate(
    async ({ sources, viewport, wanted }) => {
      const canvas = document.createElement("canvas")
      const context = canvas.getContext("2d", { willReadFrequently: true })!
      const pictures: { number: number; width: number; height: number; rgb: string }[] = []
      for (const source of sources) {
        const image = new Image()
        image.src = "data:image/jpeg;base64," + source
        await image.decode()
        const { width, height } = image
        canvas.width = width
        canvas.height = height
        context.drawImage(image, 0, 0)
        const scaleX = width / viewport.width
        const scaleY = height / viewport.height
        // Allow integer dimension rounding, but reject a different aspect ratio or unreadable bits.
        const scale = Math.max(scaleX, scaleY)
        if (
          Math.abs(width - viewport.width * scale) > 2 ||
          Math.abs(height - viewport.height * scale) > 2 ||
          Math.min(scaleX, scaleY) * 10 < 2
        )
          continue
        const { data } = context.getImageData(0, 0, width, height)
        let number = 0
        for (let bit = 0; bit < 12; bit++) {
          const x = Math.floor((bit * 10 + 5) * scaleX)
          if (data[(Math.floor(5 * scaleY) * width + x) * 4]! > 128) number |= 1 << bit
        }
        if (!wanted.includes(number)) continue
        const rgb = new Uint8Array(width * height * 3)
        for (let i = 0; i < width * height; i++)
          for (let c = 0; c < 3; c++) rgb[i * 3 + c] = data[i * 4 + c]!
        let text = ""
        for (let i = 0; i < rgb.length; i += 32_768)
          text += String.fromCharCode(...rgb.subarray(i, i + 32_768))
        pictures.push({ number, width, height, rgb: btoa(text) })
      }
      const color = getComputedStyle(document.body).backgroundColor
      return {
        background: color
          .match(/[\d.]+/g)!
          .slice(0, 3)
          .map(Number),
        pictures,
      }
    },
    { sources: jpegs.map((jpeg) => jpeg.toString("base64")), viewport, wanted },
  )
  return {
    background,
    pictures: pictures.map((picture): Picture => ({
      ...picture,
      rgb: Buffer.from(picture.rgb, "base64"),
    })),
  }
}

/** What the pictures say about a frame whose computed opacity fell, or undefined when none did. */
export async function readFadeEnd(
  page: Page,
  recording: Recording,
  heading: string,
  pictures: Pictures,
): Promise<Paint | undefined> {
  const { frames } = recording
  const drop = findDrop(recording, heading)
  if (!drop) return
  const frame = frames[drop.at]!
  if (drop.reason) return { frame, verdict: "not at the end", detail: drop.reason }
  // The marker holds 12 bits.
  if (frames.length > 4095) return { frame, verdict: "no picture", detail: "too many frames" }
  // The frame itself, the ones right after it, and the strongest ones before it.
  const wanted = [1, 2, 3, 4, 5, 6].map((step) => drop.at + step)
  const before = frames.slice(0, drop.at).map(({ opacity, heads }, index) => ({
    number: index + 1,
    opacity: heads[0] === heading ? opacity : 0,
  }))
  before.sort((a, b) => b.opacity - a.opacity)
  wanted.push(...before.slice(0, 2).map(({ number }) => number))
  const decoded = await decode(page, pictures, wanted)
  return judgeDrop(frames, drop.at, decoded.pictures, pictures.viewport, decoded.background)
}
