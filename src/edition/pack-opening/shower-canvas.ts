import type { TierId } from "../../gacha/prizes"
import { fanfares } from "./fanfare"
import { disc, glint, paint } from "./light"
import { placeOf, shower, type Particle, type Stage } from "./shower"

/** A canvas larger than this many pixels is drawn coarser. */
const mostPixels = 3_200_000
/** After this many frames in a row that each took longer than `slowFrame` (ms), every other particle goes. */
const slowFrames = 4
const slowFrame = 34

const sprite = (size: number, draw: Parameters<typeof paint>[2]) =>
  paint(document.createElement("canvas"), size, draw)

type Cast = {
  tier: TierId
  named: number
  stage: Stage
  measure: () => Stage["name"]
  particles: Particle[]
  /** The last particle is gone by then. */
  last: number
}

export function showerCanvas(canvas: HTMLCanvasElement, signal: AbortSignal) {
  let context: CanvasRenderingContext2D | null = null
  let sprites:
    | { lit: HTMLCanvasElement; dark: HTMLCanvasElement; glint: HTMLCanvasElement }
    | undefined
  let stage: Stage | undefined
  let frame = 0
  let cast: Cast | undefined
  let show: (Cast & { origin: number }) | undefined
  let scale = 1
  /** Set once for the rest of the reveal: a device that was too slow stays on half of them. */
  let thinned = false

  function clear() {
    cancelAnimationFrame(frame)
    frame = 0
    show = undefined
    context?.setTransform(1, 0, 0, 1, 0, 0)
    context?.clearRect(0, 0, canvas.width, canvas.height)
  }
  signal.addEventListener("abort", clear, { once: true })

  function draw(now: number) {
    if (!context || !sprites || !show) return
    const { stage, named } = show
    context.setTransform(1, 0, 0, 1, 0, 0)
    context.clearRect(0, 0, canvas.width, canvas.height)
    const time = now - show.origin
    for (const pass of ["far", "light", "near"] as const) {
      context.globalCompositeOperation = pass === "light" ? "lighter" : "source-over"
      for (const [i, particle] of show.particles.entries()) {
        if (particle.born > time) break
        if (thinned && i % 2) continue
        const layer = particle.kind !== "coin" ? "light" : particle.layer === 2 ? "near" : "far"
        if (layer !== pass) continue
        const place = placeOf(particle, time, stage, named)
        if (!place) continue
        const { x, y, size, alpha } = place
        context.globalAlpha = alpha
        if (particle.kind === "coin") {
          const turned = Math.cos(particle.turn + (time - particle.born) * particle.spin)
          const lean = particle.lean
          const wide = Math.max(0.1, Math.abs(turned))
          const [cos, sin] = [Math.cos(lean) * scale, Math.sin(lean) * scale]
          context.setTransform(cos * wide, sin * wide, -sin, cos, x * scale, y * scale)
          context.drawImage(
            turned > 0 ? sprites.lit : sprites.dark,
            -size / 2,
            -size / 2,
            size,
            size,
          )
          continue
        }
        context.setTransform(scale, 0, 0, scale, 0, 0)
        if (particle.kind === "glint") {
          context.drawImage(sprites.glint, x - size, y - size, size * 2, size * 2)
          continue
        }
        // Motes and sparks leave a short trail.
        const before = placeOf(particle, Math.max(particle.born, time - 30), stage, named) ?? place
        context.strokeStyle = particle.kind === "spark" && !particle.warm ? "#fffaf0" : "#f3d58a"
        context.lineCap = "round"
        context.lineWidth = size
        context.beginPath()
        context.moveTo(before.x, before.y)
        context.lineTo(x + 0.01, y)
        context.stroke()
      }
    }
  }

  return {
    clear,
    /** Everything that takes time to set up, so that none of it falls into the reveal. */
    prepare() {
      if (signal.aborted) return
      sprites ??= {
        lit: sprite(144, disc(true)),
        dark: sprite(144, disc(false)),
        glint: sprite(64, glint),
      }
      if (context || !stage) return
      scale = Math.min(
        devicePixelRatio || 1,
        2,
        Math.sqrt(mostPixels / (stage.width * stage.height)),
      )
      canvas.width = Math.round(stage.width * scale)
      canvas.height = Math.round(stage.height * scale)
      context = canvas.getContext("2d")
    },
    resize(next: Stage) {
      const running = show
      clear()
      stage = next
      cast = undefined
      context = null
      if (running) this.play(running.tier, running.origin, running.measure)
    },
    /** Works out every particle ahead, for the page as it is now. */
    arrange(tier: TierId, measure: () => Stage["name"]) {
      this.prepare()
      if (!stage || signal.aborted) return
      const name = measure()
      const place: Stage = name ? { ...stage, name } : stage
      const particles = shower(tier, place, 201)
      const last = Math.max(...particles.map(({ born, life }) => born + life))
      cast = { tier, named: fanfares[tier].name, stage: place, measure, particles, last }
    },
    play(tier: TierId, origin: number, measure: () => Stage["name"]) {
      this.prepare()
      if (cast?.tier !== tier) this.arrange(tier, measure)
      if (!cast || signal.aborted) return
      const { last } = cast
      show = { ...cast, origin }
      let previous = performance.now()
      let slow = 0
      const step = (now: number) => {
        slow = now - previous > slowFrame ? slow + 1 : 0
        previous = now
        thinned ||= slow >= slowFrames
        if (now - origin > last) return clear()
        draw(now)
        frame = requestAnimationFrame(step)
      }
      frame = requestAnimationFrame(step)
    },
  }
}
