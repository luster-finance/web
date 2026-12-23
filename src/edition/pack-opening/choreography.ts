// What moves during a reveal, as keyframes in milliseconds from T0. It knows nothing about the page. Each part gets one
// list per property, so that the browser can run all of it off the main thread.
import type { TierId } from "../../gacha/prizes"
import { fanfares, type Fanfare } from "./fanfare"

export type Stop = { at: number; easing?: string; opacity?: number; transform?: string }
export type Part =
  | "stage"
  | "dim"
  | "blast"
  | "halo"
  | "rays"
  | "rayNear"
  | "rayFar"
  | "prism"
  | "ring"
  | "ringLate"
  | "orb"
  | "swell"
  | "silver"
  | "gold"
  | "rainbow"
  | "ripple"
  | "coin"
  | "spin"
  | "sweep"
  | "name"
  | "nameWindow"
  | "nameText"
  | "nameLight"
export type Track = { part: Part; stops: Stop[] }

const out = "cubic-bezier(.22,1,.36,1)"
const inwards = "cubic-bezier(.6,0,.9,.4)"
const both = "cubic-bezier(.65,0,.35,1)"

/** The coin freezes on a hit for this long, this large. */
export const hitStop = 90
export const hitScale = 1.25
/** The coin is in the air for this long before it lands. */
const flight = 75
/** The light is gone, and the coin not yet there, around the middle of a hush: this share of it at either end shows. */
const shown = 0.45
const dimmed = 0.78

/** How large the light is on each step, and how much of it is gold. Every tier climbs the same ladder. */
const ladder = [
  { scale: 0.72, gold: 0 },
  { scale: 0.92, gold: 0.15 },
  { scale: 1.16, gold: 0.9 },
  { scale: 1.42, gold: 1 },
] as const

const scale = (value: number) => `scale(${value.toFixed(3)})`

/** A swing that dies down. Its first move is its widest. */
function shake(at: number, width: number, duration: number): Stop[] {
  const stops: Stop[] = [{ at, transform: "translate3d(0,0,0)" }]
  for (let t = 16; t < duration; t += 16) {
    const left = (1 - t / duration) ** 2
    const x = width * left * Math.sin((t / 1000) * 2 * Math.PI * 15 + 0.2)
    const y = width * left * Math.cos((t / 1000) * 2 * Math.PI * 12)
    stops.push({
      at: at + t,
      transform: `translate3d(${(x * 0.7).toFixed(2)}px,${(y * 0.7).toFixed(2)}px,0)`,
    })
  }
  return [...stops, { at: at + duration, transform: "translate3d(0,0,0)" }]
}

export function choreography(
  tier: TierId,
  /** The transforms of the light where it waits and where the coin will land, and how large it is as it starts. */
  orb: { from: string; to: string; size: number },
): Track[] {
  const table: Fanfare = fanfares[tier]
  const { steps, hush, hits, dip, name, afterglow, end, halo } = table
  const first = hits[0]
  const second = hits[1]
  const rank = steps.length
  const gone = hush + Math.min(130, (first - hush) * shown)
  const thrown = first - Math.min(flight, (first - hush) * shown)
  const tracks: Track[] = []
  const add = (part: Part, ...stops: Stop[]) => tracks.push({ part, stops })

  // The climb.
  add("orb", { at: 330, transform: orb.from, easing: both }, { at: 860, transform: orb.to })
  add("orb", { at: gone - 20, opacity: 1 }, { at: gone, opacity: 0 })
  const swell: Stop[] = [{ at: 0, transform: scale(orb.size) }]
  const gold: Stop[] = [{ at: 0, opacity: 0 }]
  const ripple: Stop[] = []
  for (const [i, at] of steps.entries()) {
    const step = ladder[i]!
    const until = steps[i + 1] ?? hush
    const before = i ? ladder[i - 1]!.scale * 1.05 : 0.54
    swell.push(
      { at: at - 10, transform: scale(before), easing: out },
      { at: at + 90, transform: scale(step.scale * 1.14), easing: both },
      { at: Math.min(at + 300, until - 20), transform: scale(step.scale) },
    )
    gold.push(
      { at, opacity: i ? ladder[i - 1]!.gold : 0, easing: out },
      { at: at + 160, opacity: step.gold },
    )
    const over = Math.min(at + 460, until)
    ripple.push(
      { at, opacity: 0.85, transform: scale(step.scale * 0.55), easing: out },
      { at: over, opacity: 0, transform: scale(step.scale * 2.1) },
    )
  }
  swell.push(
    { at: hush, transform: scale(ladder[rank - 1]!.scale * 1.05), easing: inwards },
    { at: gone, transform: scale(0.03) },
  )
  add("swell", ...swell)
  add("gold", ...gold)
  add("silver", { at: 0, opacity: 0 }, { at: steps[0]! + 160, opacity: 1 })
  add("ripple", ...ripple)
  if (rank === 4)
    add(
      "rainbow",
      { at: steps[3]!, opacity: 0, easing: out },
      { at: steps[3]! + 200, opacity: 0.6 },
    )

  // The hush: the page sinks into the dark until the hit.
  const dark = (from: number, hit: number): Stop[] => [
    { at: from, opacity: 0, easing: out },
    { at: from + Math.min(120, (hit - from) * shown), opacity: dimmed },
    { at: hit, opacity: dimmed },
    { at: hit, opacity: 0 },
  ]
  add("dim", ...dark(hush, first), ...(second ? dark(dip!, second) : []))

  // The hits.
  const strength = [0.88, 0.94, 0.85, 0.85][rank - 1]!
  add(
    "blast",
    ...hits.flatMap((hit, i): Stop[] => [
      { at: hit, opacity: 0 },
      { at: hit, opacity: i ? 1 : strength, easing: "cubic-bezier(.2,.6,.4,1)" },
      { at: hit + (i ? 460 : 340), opacity: 0 },
    ]),
  )
  for (const [part, delay] of [
    ["ring", 0],
    ["ringLate", 120],
  ] as const) {
    if (delay && rank < 3) continue
    add(
      part,
      ...hits.flatMap((hit, i): Stop[] => [
        { at: hit + delay, opacity: 0, transform: scale(0.4) },
        { at: hit + delay, opacity: 0.4 + rank * 0.15, transform: scale(0.4), easing: out },
        { at: hit + delay + 620, opacity: 0, transform: scale(2.4 + rank * 0.3 + i * 0.6) },
      ]),
    )
  }
  add("stage", ...hits.flatMap((hit) => shake(hit, table.shake.width, table.shake.duration)))

  // The light behind the coin.
  const lit = (full: number, fallen: number): Stop[] => [
    { at: first, opacity: 0 },
    { at: first, opacity: full * 0.5, easing: out },
    { at: first + 300, opacity: full * (second ? 0.8 : 1) },
    ...(second
      ? [
          { at: dip!, opacity: full * 0.8, easing: out },
          { at: dip! + 240, opacity: full * 0.12 },
          { at: second, opacity: full * 0.12 },
          { at: second, opacity: full * 0.6, easing: out },
          { at: second + 300, opacity: full },
        ]
      : []),
    { at: afterglow, opacity: full, easing: "ease-in-out" },
    { at: end - 380, opacity: full * fallen, easing: "ease-in" },
    { at: end, opacity: full * 0.06 },
  ]
  add("halo", ...lit(halo, 0.6))
  add("rays", ...lit(1, 0.35))
  add(
    "rays",
    ...hits.flatMap((hit): Stop[] => [
      { at: hit, transform: scale(0.72), easing: out },
      { at: hit + 620, transform: scale(1) },
    ]),
  )
  const turn = (end - first) / 1000
  add(
    "rayNear",
    { at: first, transform: "rotate(0deg)" },
    { at: end, transform: `rotate(${(turn * 13).toFixed(0)}deg)` },
  )
  add(
    "rayFar",
    { at: first, transform: "rotate(0deg)" },
    { at: end, transform: `rotate(${(turn * -8).toFixed(0)}deg)` },
  )
  if (second) {
    add(
      "prism",
      { at: second, opacity: 0 },
      { at: second, opacity: 0.5, easing: out },
      { at: second + 360, opacity: 0.95 },
      { at: afterglow, opacity: 0.95, easing: "ease-in-out" },
      { at: end - 380, opacity: 0.4, easing: "ease-in" },
      { at: end, opacity: 0 },
    )
    add(
      "prism",
      { at: second, transform: `${scale(0.6)} rotate(0deg)`, easing: out },
      { at: second + 700, transform: `${scale(1)} rotate(14deg)` },
      { at: end, transform: `${scale(1.04)} rotate(70deg)` },
    )
  }

  // The coin comes from in front of the page, face on, and stops dead.
  const land = (hit: number, rest: number): Stop[] => [
    { at: hit, transform: scale(hitScale) },
    { at: hit + hitStop, transform: scale(hitScale), easing: out },
    { at: hit + hitStop + 380, transform: scale(rest) },
  ]
  add("coin", { at: thrown, opacity: 0 }, { at: (thrown + first) / 2, opacity: 1 })
  add(
    "coin",
    { at: thrown, transform: scale(3.2), easing: inwards },
    ...land(first, 1),
    ...(second
      ? [
          { at: dip!, transform: scale(1), easing: out },
          { at: second - flight, transform: scale(0.9), easing: inwards },
          ...land(second, 1),
        ]
      : []),
  )
  // It leans in the last light, and is straight again when it leaves.
  const lean = (degrees: number) => `perspective(700px) rotateY(${degrees}deg)`
  const rest = end - 200 - afterglow
  add(
    "spin",
    { at: afterglow, transform: lean(0), easing: both },
    { at: afterglow + rest * 0.35, transform: lean(-16), easing: both },
    { at: afterglow + rest * 0.72, transform: lean(11), easing: both },
    { at: end - 200, transform: lean(0) },
  )
  const [before, after] = [
    "translate3d(-190%,0,0) skewX(-18deg)",
    "translate3d(340%,0,0) skewX(-18deg)",
  ]
  add(
    "sweep",
    ...[...hits.map((hit) => hit + hitStop + 120), afterglow + 80].flatMap((at): Stop[] => [
      { at, transform: before, easing: both },
      { at: at + 560, transform: after },
    ]),
  )

  // The name is wiped on from left to right by a light that crosses it once.
  const wipe = 440
  const across = (from: number, to: number): Stop[] => [
    { at: name, transform: `translate3d(${from}%,0,0)`, easing: both },
    { at: name + wipe, transform: `translate3d(${to}%,0,0)` },
  ]
  add("nameWindow", ...across(-101, 0))
  add("nameText", ...across(101, 0))
  add("nameLight", ...across(-50, 50))
  add(
    "nameLight",
    { at: name, opacity: 0 },
    { at: name + 80, opacity: 1 },
    { at: name + wipe - 60, opacity: 1 },
    { at: name + wipe + 120, opacity: 0 },
  )
  add("name", { at: end - 360, opacity: 1, easing: "ease-in" }, { at: end - 20, opacity: 0 })
  return tracks
}
