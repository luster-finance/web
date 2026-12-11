// Moves the generated last keyframe so its light peak sits on the mobile result coin (y 472.5 of 1920,
// 24.6%). gemini-3-pro-image placed the peak near 39% however it was asked. The glow is smooth and its edges
// are cream, so the shift extends the edge rows (virtual-pixel edge). Repeating the edge row draws faint streaks, so
// a blurred copy is blended over the filled band and the 150 px above it.
// Usage: bun run docs/mocks/lus-98/scripts/place-last.ts <in.png> <out.png>
import { $ } from "bun"

import { peak } from "./peak"

export const PEAK_TARGET = { x: 540, y: 472.5 }
const [src, out] = process.argv.slice(2)
if (!src || !out) throw new Error("usage: place-last.ts <in.png> <out.png>")
const p = await peak(src)
const dx = Math.round(PEAK_TARGET.x - p.x)
const dy = Math.round(PEAK_TARGET.y - p.y)
const [w, h] = (await $`magick identify -format "%w %h" ${src}`.text())
  .trim()
  .split(" ")
  .map(Number)
const band = Math.abs(dy) + 150
const top = dy < 0 ? h - band : 0
// gradient:A-B runs top to bottom; the mask is white at the frame edge being filled.
const ramp = [
  "(",
  "-size",
  `${w}x${band}`,
  dy < 0 ? "gradient:black-white" : "gradient:white-black",
  ")",
]
const mask = [
  "(",
  "-size",
  `${w}x${h}`,
  "xc:black",
  ...ramp,
  "-geometry",
  `+0+${top}`,
  "-composite",
  ")",
]
const shift = ["-virtual-pixel", "edge", "-distort", "SRT", `0,0 1 0 ${dx},${dy}`]
await $`magick ${[src, ...shift, "(", "+clone", "-blur", "0x40", ")", ...mask, "-composite", "-strip", `PNG24:${out}`]}`
console.log({ before: p, shift: { dx, dy }, after: await peak(out) })
