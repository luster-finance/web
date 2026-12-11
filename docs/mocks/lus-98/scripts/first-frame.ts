import { mkdirSync } from "node:fs"

// Builds the first keyframe (9:16, 1080x1920) from the LUS-76 pack without any model.
// pack-top-cream.png (2048x2731) is the 2.56x source of public/gacha/pack.webp on exact #F6F4EE with its soft
// contact shadow. It is scaled to 1080 wide, so the pack keeps pack.webp's size in the frame (54.5% of the
// width), and padded top and bottom with #F6F4EE to 9:16.
// Usage: bun run docs/mocks/lus-98/scripts/first-frame.ts   (needs ImageMagick 7 `magick` and git)
import { $ } from "bun"

const SOURCE_REF = "origin/docs/lus-76-gacha-media:docs/mocks/lus-76/media/pack-top-cream.png"
const CREAM = "#F6F4EE"
const dir = "docs/mocks/lus-98/keyframes"
mkdirSync(dir, { recursive: true })
const src = `${dir}/.pack-top-cream.png`
await $`git show ${SOURCE_REF} > ${src}`
await $`magick ${src} -filter Lanczos -resize 1080x -background ${CREAM} -gravity center -extent 1080x1920 -strip PNG24:${dir}/first-9x16.png`
await $`rm ${src}`
// Pack box in the keyframe, from the matching cutout's alpha (1116x1795+466+448 at 2048 wide).
const k = 1080 / 2048
const pad = (1920 - Math.round(2731 * k)) / 2
const box = { x: 466 * k, y: 448 * k + pad, w: 1116 * k, h: 1795 * k }
console.log(
  "first-9x16.png pack box (px):",
  Object.fromEntries(Object.entries(box).map(([a, b]) => [a, +b.toFixed(1)])),
)
