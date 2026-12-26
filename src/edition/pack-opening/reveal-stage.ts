// The elements of a reveal and how they are played. choreography.ts and shower.ts decide what they do.
import { tiers, type TierId } from "../../gacha/prizes"
import { h } from "../../ui"
import { choreography, type Part, type Stop, type Track } from "./choreography"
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

type Light = Parameters<typeof choreography>[1]
type Player = { animation: Animation; first: number }
/** This many animations are set up in one go. */
const batch = 6

/** `free` tells when the show may be set up: not while a finger or the tear moves the pack. */
export function revealStage(signal: AbortSignal, free: () => boolean) {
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
  const orb = div("orb", ripple, swell)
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
  // What is still to be set up: first the light, then the show itself.
  let undrawn: (() => void)[] = []
  let unset: (() => void)[] = []
  let working = false
  let arranged: { key: string; players: Player[]; late: Track[] } | undefined
  let rising:
    | {
        tier: TierId
        light: Light
        origin: number
        players: Player[]
        all: Player[]
        until: AbortSignal
      }
    | undefined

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

  /** Does the next piece, if one may be done now. While none may, no timer runs, and `resume` starts it again. */
  function work(delay = 0) {
    if (working || signal.aborted || !(undrawn.length || (unset.length && free()))) return
    working = true
    setTimeout(() => {
      working = false
      if (signal.aborted) return
      const job = undrawn.shift() ?? (free() ? unset.shift() : undefined)
      job?.()
      work(16)
    }, delay)
  }

  /** Finishes at once what is not set up yet. */
  function settle() {
    for (const job of [...undrawn, ...unset]) job()
    undrawn = []
    unset = []
  }

  const showOf = (tier: TierId, light: Light) => JSON.stringify([tier, light])
  /** The opening moves the light itself until it has risen. What is made later wins, so these wait for the tear. */
  const early = ({ part }: Track) => part !== "orb"
  const nameBox = () =>
    name.hidden
      ? undefined
      : { top: name.offsetTop, width: nameText.offsetWidth, height: nameText.offsetHeight }

  return {
    /** What lies behind the pack, and what lies in front of it. */
    back: [dim, glow, blast, fieldCanvas],
    front: [orb, coin, name],
    stage,
    orb,
    swell,
    coin,
    spin,
    name,
    field,
    /** Draws what the tier needs while the pack still waits, one piece at a time. */
    prepare(tier: TierId) {
      if (painted) return
      painted = tier
      undrawn = paintings(tier)
      work()
    },
    /**
     * Works out the whole show ahead, in the same way, so that the tear only has to start it. Nothing of it applies
     * before that. `dress` puts the coin and the name in place. A change of the page's size asks for it again.
     */
    arrange(tier: TierId, light: Light, dress: () => void) {
      const all = choreography(tier, light)
      const tracks = all.filter(early)
      const show = {
        key: showOf(tier, light),
        players: [] as Player[],
        late: all.filter((track) => !early(track)),
      }
      arranged = undefined
      unset = [
        dress,
        () => field.arrange(tier, nameBox),
        ...Array.from({ length: Math.ceil(tracks.length / batch) }, (_, i) => () => {
          for (const { part, stops } of tracks.slice(i * batch, (i + 1) * batch))
            show.players.push(player(parts[part], stops))
        }),
        () => (arranged = show),
      ]
      work()
    },
    /** Goes on with the setup, once `free` may have changed. */
    resume: () => work(),
    /** Gives up what is not set up yet: this opening has no reveal. */
    discard() {
      undrawn = []
      unset = []
    },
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
    /** Writes the name of the tier, still behind its window. */
    label(tier: TierId | null) {
      name.hidden = !tier
      nameText.textContent = tiers.find(({ id }) => id === tier)?.name ?? ""
    },
    /** Starts everything at once, on the clock of the page. An abort leaves each part where it is. */
    play(tier: TierId, origin: number, light: Light, until: AbortSignal) {
      // With reduced motion nothing was drawn, and it can have been turned off since.
      this.prepare(tier)
      settle()
      const show =
        arranged?.key === showOf(tier, light)
          ? arranged
          : { players: [], late: choreography(tier, light) }
      const late = show.late.map(({ part, stops }) => player(parts[part], stops))
      const all = [...show.players, ...late]
      start(all, origin, until)
      const players = late.filter((_, i) => !early(show.late[i]!))
      rising = { tier, light, origin, players, all, until }
      field.play(tier, origin, nameBox)
    },
    /** The page changed its size during the show: the light goes to where the coin is now. A stopped show stays so. */
    aim(to: string) {
      if (!rising || rising.until.aborted) return
      const tracks = choreography(rising.tier, { ...rising.light, to }).filter(
        (track) => !early(track),
      )
      // New animations on the same clock. WebKit can leave the light where it was when a running one gets new frames.
      const { all, origin, players } = rising
      rising.players = tracks.map(({ part, stops }, i) => {
        const next = player(parts[part], stops)
        next.animation.startTime = origin + next.first
        all[all.indexOf(players[i]!)] = next
        players[i]!.animation.cancel()
        return next
      })
    },
  }
}

function keyframes(stops: Stop[]): Keyframe[] {
  const [first, last] = [stops[0]!.at, stops.at(-1)!.at]
  return stops.map(({ at, ...frame }) => ({ ...frame, offset: (at - first) / (last - first) }))
}

/** An animation that does nothing until it gets its time to start. */
function player(element: HTMLElement, stops: Stop[]): Player {
  const [first, last] = [stops[0]!.at, stops.at(-1)!.at]
  const effect = new KeyframeEffect(element, keyframes(stops), {
    duration: last - first,
    fill: "forwards",
  })
  return { animation: new Animation(effect, document.timeline), first }
}

function start(players: Player[], origin: number, until: AbortSignal) {
  if (until.aborted) return
  for (const { animation, first } of players) animation.startTime = origin + first
  until.addEventListener(
    "abort",
    () => {
      for (const { animation } of players) {
        try {
          animation.commitStyles()
        } catch {
          // The element is no longer drawn.
        }
        animation.cancel()
      }
    },
    { once: true },
  )
}
