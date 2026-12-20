// LUS-133 design mock: an avatar drawn from the wallet address alone (no network, no external service).
// The same address always gives the same SVG. Three candidate styles are compared before one is chosen.

export const avatarStyles = ["facets", "glow", "segments"] as const
export type AvatarStyle = (typeof avatarStyles)[number]

// Brand tokens plus a few colors derived from them (docs/specs/lus-133-header-menu-avatar.md).
// Ink (#16140F) is left out on purpose: the Luster mark is an ink ellipse, so the avatar never uses it.
export const avatarPalette = {
  cream: "#F6F4EE", // neutral
  highlight: "#F3E3B5", // luster-highlight
  gold: "#A8823A", // tertiary
  sand: "#D8C08E", // derived: gold mixed with highlight
  clay: "#C0836A", // derived: negative lightened toward highlight
  sage: "#7F9D8A", // derived: positive lightened
  slate: "#6E6A60", // secondary
  stone: "#B9B4A6", // tier-common
} as const

const accents = ["gold", "sand", "clay", "sage", "slate", "stone"] as const
const lights = ["cream", "highlight"] as const

// FNV-1a over the address, then mulberry32: a fast, stable stream of numbers from one string.
function seed(address: string) {
  let h = 0x811c9dc5
  for (let i = 0; i < address.length; i++) {
    h ^= address.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}
function stream(address: string) {
  let a = seed(address)
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const pick = <T>(next: () => number, items: readonly T[]) =>
  items[Math.floor(next() * items.length)]
function twoAccents(next: () => number) {
  const first = pick(next, accents)
  const rest = accents.filter((c) => c !== first)
  return [first, pick(next, rest)].map((c) => avatarPalette[c])
}

// 40x40 units: content clipped to r=18, then a 2-unit white ring. The 1px outline sits outside in CSS.
const frame = (id: string, body: string, defs = "") =>
  `<svg viewBox="0 0 40 40" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><defs><clipPath id="${id}"><circle cx="20" cy="20" r="19"/></clipPath>${defs}</defs><g clip-path="url(#${id})">${body}</g><circle cx="20" cy="20" r="18.75" fill="none" stroke="#FFFFFF" stroke-width="2.5"/></svg>`

function facets(next: () => number, id: string) {
  const [c1, c2] = twoAccents(next)
  const bg = avatarPalette[pick(next, lights)]
  const cell = 10
  const shapes: string[] = []
  // 4x4 cells, each split on one diagonal into two triangles. The right half mirrors the left half.
  for (let row = 0; row < 4; row++)
    for (let col = 0; col < 2; col++) {
      const flip = next() < 0.5
      const fills = [0, 1].map(() => {
        const r = next()
        return r < 0.38 ? bg : r < 0.72 ? c1 : c2
      })
      for (const mirror of [false, true]) {
        const x = (mirror ? 3 - col : col) * cell,
          y = row * cell
        const d = flip !== mirror
        const tri = d
          ? [
              `${x},${y} ${x + cell},${y} ${x},${y + cell}`,
              `${x + cell},${y} ${x + cell},${y + cell} ${x},${y + cell}`,
            ]
          : [
              `${x},${y} ${x + cell},${y} ${x + cell},${y + cell}`,
              `${x},${y} ${x + cell},${y + cell} ${x},${y + cell}`,
            ]
        tri.forEach((points, i) => shapes.push(`<polygon points="${points}" fill="${fills[i]}"/>`))
      }
    }
  return frame(id, `<rect width="40" height="40" fill="${bg}"/>${shapes.join("")}`)
}

function glow(next: () => number, id: string) {
  const [c1, c2] = twoAccents(next)
  const bg = avatarPalette[pick(next, lights)]
  const angle = next() * Math.PI * 2
  const spot = (a: number, r: number) =>
    [20 + Math.cos(a) * r, 20 + Math.sin(a) * r].map((v) => v.toFixed(1))
  const [x1, y1] = spot(angle, 9),
    [x2, y2] = spot(angle + Math.PI * (0.75 + next() * 0.5), 10)
  const defs = `<radialGradient id="${id}a" cx="${x1}" cy="${y1}" r="22" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c1}" stop-opacity="0"/></radialGradient><radialGradient id="${id}b" cx="${x2}" cy="${y2}" r="20" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${c2}"/><stop offset="1" stop-color="${c2}" stop-opacity="0"/></radialGradient>`
  return frame(
    id,
    `<rect width="40" height="40" fill="${bg}"/><rect width="40" height="40" fill="url(#${id}a)"/><rect width="40" height="40" fill="url(#${id}b)"/>`,
    defs,
  )
}

function segments(next: () => number, id: string) {
  const [c1, c2] = twoAccents(next)
  const bg = avatarPalette[pick(next, lights)]
  const count = 6
  const start = Math.floor(next() * count) * (360 / count)
  const arc = (from: number, to: number, r1: number, r2: number) => {
    const p = (deg: number, r: number) => {
      const rad = ((deg - 90) * Math.PI) / 180
      return `${(20 + Math.cos(rad) * r).toFixed(2)} ${(20 + Math.sin(rad) * r).toFixed(2)}`
    }
    return `M${p(from, r2)} A${r2} ${r2} 0 0 1 ${p(to, r2)} L${p(to, r1)} A${r1} ${r1} 0 0 0 ${p(from, r1)}Z`
  }
  // Six ring segments, each one of three tones, with a 6-degree gap; the core shows the second accent.
  const tones = [c1, c2, avatarPalette.stone]
  const parts = Array.from({ length: count }, (_, i) => {
    const from = start + i * 60 + 3,
      to = start + (i + 1) * 60 - 3
    return `<path d="${arc(from, to, 9.5, 17.5)}" fill="${tones[Math.floor(next() * 3)]}"/>`
  })
  return frame(
    id,
    `<rect width="40" height="40" fill="${bg}"/>${parts.join("")}<circle cx="20" cy="20" r="6" fill="${c1}"/>`,
  )
}

let uid = 0
/** SVG markup for one address. `id` keeps clip and gradient ids unique when many avatars share a page. */
export function avatarSvg(address: string, style: AvatarStyle, id = "av" + uid++) {
  const next = stream(address + ":" + style)
  return style === "facets"
    ? facets(next, id)
    : style === "glow"
      ? glow(next, id)
      : segments(next, id)
}
