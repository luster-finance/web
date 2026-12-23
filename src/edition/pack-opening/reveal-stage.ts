// The elements of a reveal and how they are played. choreography.ts and shower.ts decide what they do.
import { tiers, type TierId } from "../../gacha/prizes"
import { h } from "../../ui"
import { choreography, type Part, type Stop } from "./choreography"
import { fanfares } from "./fanfare"
import { paint, prism, rays } from "./light"
import { showerCanvas } from "./shower-canvas"

const div = (className: string, ...children: HTMLElement[]) => h("div", { className }, children)
const ornament = (className: string) => h("i", { className })

/** Beams of the near and the far layer: how many, and how wide against their share of the circle. */
const beams = {
  common: [[14, 0.2]],
  scarce: [[18, 0.38]],
  rare: [
    [16, 0.52],
    [26, 0.3],
  ],
  grail: [
    [18, 0.62],
    [30, 0.36],
  ],
} as const satisfies Record<TierId, readonly (readonly [number, number])[]>

export function revealStage(signal: AbortSignal) {
  const [rayNear, rayFar, prismCanvas] = ["ray", "ray", "colours"].map((className) =>
    h("canvas", { className }),
  ) as [HTMLCanvasElement, HTMLCanvasElement, HTMLCanvasElement]
  const fieldCanvas = h("canvas", { className: "fx" })
  const nameText = h("span", { className: "name-text" })
  const nameWindow = h("span", { className: "name-window" }, nameText)
  const nameLight = ornament("name-light")
  const swell = div(
    "orb-swell",
    ornament("orb-white"),
    ornament("orb-silver"),
    ornament("orb-gold"),
    ornament("orb-rainbow"),
    ornament("orb-wisp"),
  )
  const ripple = ornament("orb-ripple")
  const orb = div("orb", ripple, swell, ornament("orb-wait"))
  const glint = ornament("sweep")
  const coinFx = div("coin-fx", glint)
  const spin = div("coin-spin", coinFx)
  const coin = div("coin-pos", spin)
  const dim = div("dim")
  const blast = div("blast")
  const halo = div("halo")
  const raysBox = div("rays", rayFar, rayNear)
  const [ring, ringLate] = [div("ring"), div("ring")]
  const glow = div("glowset", halo, raysBox, div("prism", prismCanvas), ring, ringLate)
  const name = div("tier-name", nameWindow, nameLight)
  const stage = div("pack-stage")
  const field = showerCanvas(fieldCanvas, signal)
  const [, silver, gold, rainbow] = swell.children as unknown as HTMLElement[]
  const parts: Record<Part, HTMLElement> = {
    stage,
    dim,
    blast,
    halo,
    rays: raysBox,
    rayNear,
    rayFar,
    prism: prismCanvas,
    ring,
    ringLate,
    orb,
    swell,
    silver: silver!,
    gold: gold!,
    rainbow: rainbow!,
    ripple,
    coin,
    spin,
    sweep: glint,
    name,
    nameWindow,
    nameText,
    nameLight,
  }
  let painted: TierId | undefined

  const paintings = (tier: TierId): (() => void)[] => {
    const bright = tier === "rare" || tier === "grail"
    const strengths: readonly number[] = fanfares[tier].rays
    return [
      ...beams[tier].map(([count, width], i) => () => {
        const canvas = [rayNear, rayFar][i]!
        paint(canvas, 640, rays(bright, count, width))
        canvas.style.opacity = String(strengths[i])
      }),
      ...(tier === "grail" ? [() => void paint(prismCanvas, 512, prism)] : []),
      () => field.prepare(),
    ]
  }

  return {
    /** What lies behind the pack, and what lies in front of it. */
    back: [dim, glow, blast, fieldCanvas],
    front: [orb, coin, name],
    stage,
    orb,
    coin,
    spin,
    glow,
    name,
    field,
    /** Draws what the tier needs while the pack still waits, one piece at a time. */
    prepare(tier: TierId) {
      if (painted) return
      painted = tier
      let left = paintings(tier)
      const next = () => {
        const [first, ...rest] = left
        if (!first || signal.aborted) return
        first()
        left = rest
        setTimeout(next, 16)
      }
      setTimeout(next)
      this.settle = () => {
        for (const draw of left) draw()
        left = []
      }
    },
    /** Finishes at once what `prepare` has not drawn yet. */
    settle() {},
    /** Puts the light back as it was before a reveal. */
    calm() {
      for (const part of [silver, gold, rainbow]) part!.style.opacity = "0"
      swell.style.transform = "none"
    },
    /** Puts the won coin in place, still invisible. */
    place(image: HTMLImageElement) {
      const copy = image.cloneNode(false) as HTMLImageElement
      spin.querySelector("img")?.remove()
      spin.prepend(copy)
      coinFx.style.setProperty("--coin-img", `url("${image.src}")`)
      return copy
    },
    /** Starts everything at once, on the clock of the page. An abort leaves each part where it is. */
    play(
      tier: TierId,
      origin: number,
      light: Parameters<typeof choreography>[1],
      until: AbortSignal,
    ) {
      this.settle()
      nameText.textContent = tiers.find(({ id }) => id === tier)!.name
      for (const { part, stops } of choreography(tier, light))
        run(parts[part], stops, origin, until)
      field.play(tier, origin, () =>
        name.hidden
          ? undefined
          : {
              top: name.offsetTop,
              width: nameText.offsetWidth,
              height: nameText.offsetHeight,
            },
      )
    },
  }
}

function run(element: HTMLElement, stops: Stop[], origin: number, until: AbortSignal) {
  if (until.aborted) return
  const [first, last] = [stops[0]!.at, stops.at(-1)!.at]
  const animation = element.animate(
    stops.map(({ at, ...frame }) => ({ ...frame, offset: (at - first) / (last - first) })),
    { duration: last - first, fill: "forwards" },
  )
  animation.startTime = origin + first
  until.addEventListener(
    "abort",
    () => {
      try {
        animation.commitStyles()
      } catch {
        // The element is no longer drawn.
      }
      animation.cancel()
    },
    { once: true },
  )
}
