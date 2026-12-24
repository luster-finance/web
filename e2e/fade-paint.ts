// Linux WebKit can return a computed style from anywhere earlier in the fade for one tick as it ends, even from its start
// and one that no recorded frame had (LUS-193). The value itself therefore means nothing, and the numbers cannot tell
// that from a page that really dimmed for a frame, so the pictures of that frame decide. This file holds the decision,
// without a browser. fade-pixels.ts takes the pictures.
import type { Frame } from "./motion-recorder"

// Half an 8-bit step, the drop expectFade allows.
export const wobble = 0.5 / 255
// How far below the strongest frame a picture may measure. It covers the JPEG's noise.
export const tolerance = 0.02
const tick = 1000 / 60

export type Recording = {
  frames: Frame[]
  fades: number[]
  starts: { name: string }[]
}
// A picture of the page: RGB bytes, row by row, and the number of the recorder frame painted in it.
export type Picture = { number: number; width: number; height: number; rgb: Uint8Array }
export type Paint = {
  frame: Frame
  verdict: "not fainter" | "fainter" | "no picture" | "not comparable" | "not at the end"
  detail: string
}

/** The one frame whose opacity falls as the fade ends, or why the drop is something else. Null without a drop. */
export function findDrop({ frames, fades, starts }: Recording, heading: string) {
  const from = frames.findIndex(({ heads }) => heads[0] === heading)
  if (from < 0) return null
  let strongest = 0
  const drops: number[] = []
  for (const [index, { opacity }] of frames.entries()) {
    if (index < from) continue
    if (opacity < strongest - wobble) drops.push(index)
    strongest = Math.max(strongest, opacity)
  }
  const [at] = drops
  if (at === undefined) return null
  const reason = () => {
    if (drops.length > 1) return `${drops.length} frames are below an earlier one`
    if (fades.length !== 1 || starts.length !== 1) return `${starts.length} fades started`
    const before = frames.slice(from, at)
    const times = before.map(({ fadeTime }) => fadeTime)
    if (times.some((time, i) => time === null || (i > 0 && time < times[i - 1]!)))
      return "the fade did not run on from its start"
    const last = before.at(-1)!
    const frame = frames[at]!
    if (frame.animation !== last.animation) return "another fade runs"
    // Without a running fade the clock tells whether it had time to end.
    const time = frame.fadeTime ?? last.fadeTime! + frame.t - last.t
    if (time < last.fadeTime!) return "the fade went back"
    if (time < fades[0]! - tick) return `the fade was at ${Math.round(time)} of ${fades[0]} ms`
    const after = frames.slice(at + 1)
    if (
      !after.length ||
      after.some((f) => f.opacity !== 1 || f.filter !== "none" || f.heads[0] !== heading)
    )
      return "the page is not at full strength in every later frame"
    return null
  }
  return { at, reason: reason() }
}

const block = 6
const tile = 8
// The mean square difference from the background, in 8-bit steps, of a tile with something in it.
const visible = 9

// Block means of the picture's difference from the background. They even out the JPEG's noise and the fade's blur.
function ink(
  { width, rgb }: Picture,
  { top, bottom }: { top: number; bottom: number },
  background: number[],
) {
  const columns = Math.floor(width / block)
  const rows = Math.floor((bottom - top) / block)
  const means = new Float64Array(columns * rows * 3)
  for (let y = 0; y < rows * block; y++)
    for (let x = 0; x < columns * block; x++)
      for (let c = 0; c < 3; c++) {
        const at = (Math.floor(y / block) * columns + Math.floor(x / block)) * 3 + c
        means[at]! += (rgb[((top + y) * width + x) * 3 + c]! - background[c]!) / (block * block)
      }
  return { columns, rows, means }
}

/** How strong the body is in `picture`, against `reference`, which shows the same page at full strength. The body fades over
 * a plain background, so its difference from that background grows with its strength. The answer is the strength that a
 * quarter of the reference's tiles do not reach: a placeholder that pulses on its own dims only its own tiles. A tile
 * that went blank has no strength. One that shows something else counts among the faintest, and a quarter of those
 * means another screen. */
export function strengthOf(
  picture: Picture,
  reference: Picture,
  area: { top: number; bottom: number },
  background: number[],
) {
  if (picture.width !== reference.width || picture.height !== reference.height) return null
  const a = ink(picture, area, background)
  const b = ink(reference, area, background)
  const strengths: number[] = []
  let different = 0
  for (let row = 0; row < a.rows; row += tile)
    for (let column = 0; column < a.columns; column += tile) {
      let both = 0
      let own = 0
      let other = 0
      let count = 0
      for (let y = row; y < Math.min(row + tile, a.rows); y++)
        for (let x = column; x < Math.min(column + tile, a.columns); x++)
          for (let c = 0; c < 3; c++) {
            const p = a.means[(y * a.columns + x) * 3 + c]!
            const r = b.means[(y * a.columns + x) * 3 + c]!
            both += p * r
            own += p * p
            other += r * r
            count++
          }
      // A tile that is empty in the reference says nothing.
      if (other / count < visible) continue
      if (own / count >= visible && both < 0.9 * Math.sqrt(own * other)) different++
      else strengths.push(both / other)
    }
  const tiles = strengths.length + different
  if (tiles < 8 || different * 4 >= tiles) return null
  strengths.sort((x, y) => x - y)
  return { strength: strengths[Math.floor(tiles / 4) - different]!, tiles }
}

/** Whether the page was painted fainter in the frame whose computed opacity fell. Anything short of a clear answer is not
 * "not fainter", and the test fails. */
export function judgeDrop(
  frames: Frame[],
  at: number,
  pictures: Picture[],
  viewport: { width: number; height: number },
  background: number[],
): Paint {
  const frame = frames[at]!
  const answer = (verdict: Paint["verdict"], detail: string): Paint => ({ frame, verdict, detail })
  const shown = pictures.filter(({ number }) => number === at + 1)
  if (!shown.length) return answer("no picture", "none shows this frame")
  const earlier = frames.slice(0, at).filter(({ heads }) => heads[0] === frame.heads[0])
  const limit = Math.max(...earlier.map(({ opacity }) => opacity)) - tolerance
  // Only the page at rest after the fade says what full strength looks like. A picture taken during the fade can be
  // older than its number. The opening screen shares the page's layout, so either one can stand for the other.
  const references = pictures
    .filter(({ number }) => {
      const other = frames[number - 1]
      return (
        number > at + 1 &&
        other?.opacity === 1 &&
        other.heads[0] === frame.heads[0] &&
        other.scrollY === frame.scrollY
      )
    })
    .slice(0, 3)
  if (!references.length)
    return answer("not comparable", "no picture shows the page after the fade")
  const scale = shown[0]!.height / viewport.height
  const header = frame.header[1]! + frame.header[3]!
  const bars = [frame.tabs, frame.drawBar].flatMap(([, y]) => (y && y > header ? [y] : []))
  const area = {
    top: Math.ceil((header + 4) * scale),
    bottom: Math.floor((Math.min(viewport.height, ...bars) - 4) * scale),
  }
  const measure = (picture: Picture) =>
    references.flatMap((reference) => {
      const result = strengthOf(picture, reference, area, background)
      return result ? [{ ...result, reference: reference.number }] : []
    })
  const lowest = (results: ReturnType<typeof measure>) =>
    results.reduce((a, b) => (a.strength <= b.strength ? a : b))
  const measured = shown.map(measure)
  if (measured.some((results) => !results.length))
    return answer("not comparable", "the pictures show different screens")
  // A page at rest cannot be weaker than this frame. If a picture says so, the pictures are behind their numbers, and a
  // faint frame may be in the next one.
  const behind = measured.flat().find(({ strength }) => strength > 1 + tolerance)
  if (behind)
    return answer(
      "not comparable",
      `frame ${behind.reference} looks weaker than this one, painted at ${behind.strength.toFixed(3)} of it`,
    )
  const { strength, tiles, reference } = lowest(measured.flat())
  const before = pictures.filter(({ number }) => number === at).flatMap(measure)
  return answer(
    strength >= limit ? "not fainter" : "fainter",
    `painted at ${strength.toFixed(3)}, limit ${limit.toFixed(3)}, ` +
      `the frame before at ${before.length ? lowest(before).strength.toFixed(3) : "unknown"}, ` +
      `${shown.length} pictures, ${tiles} tiles, against frame ${reference}`,
  )
}
