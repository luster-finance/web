// Finds the light peak of an image: the centroid of the pixels within 3 levels of the maximum luminance after
// a 270x480-grid blur. Returns the point in the image's own pixels.
// Usage: bun run docs/mocks/lus-98/scripts/peak.ts <image>
import { $ } from "bun"

const GW = 270
export async function peak(file: string) {
  const [w, h] = (await $`magick identify -format "%w %h" ${file}[0]`.text())
    .trim()
    .split(" ")
    .map(Number)
  const gh = Math.round((GW * h) / w)
  const gray = new Uint8Array(
    await $`magick ${file}[0] -colorspace Gray -resize ${GW}x${gh}! -blur 0x6 -depth 8 gray:-`.arrayBuffer(),
  )
  const max = gray.reduce((m, v) => Math.max(m, v), 0)
  let sx = 0
  let sy = 0
  let n = 0
  gray.forEach((v, i) => {
    if (v < max - 3) return
    sx += i % GW
    sy += Math.floor(i / GW)
    n++
  })
  const x = ((sx / n + 0.5) * w) / GW
  const y = ((sy / n + 0.5) * h) / gh
  return {
    x: +x.toFixed(1),
    y: +y.toFixed(1),
    xPct: +((100 * x) / w).toFixed(1),
    yPct: +((100 * y) / h).toFixed(1),
    max,
  }
}

if (import.meta.main) console.log(await peak(process.argv[2]!))
