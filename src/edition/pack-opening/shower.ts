// Where every particle of a reveal is at any moment. It knows nothing about the page: the same tier, stage and seed
// always give the same particles, and a frame that comes late shows them where they should be by then.
import type { TierId } from "../../gacha/prizes"
import { clamp } from "./effects"
import { fanfares, type Fanfare } from "./fanfare"
import { seededRandom } from "./tear-sound/engine"

/** CSS pixels. `x` and `y` are the middle of the won coin. */
export type Stage = {
  width: number
  height: number
  x: number
  y: number
  radius: number
  /** The name of the tier. It stands in the middle of the page, and nothing shows behind it. */
  name?: { top: number; width: number; height: number }
}

type Life = { born: number; life: number }
/** Drawn into the light while it grows. */
type Mote = Life & { kind: "mote"; angle: number; distance: number; size: number }
/** Thrown out by a hit. */
type Spark = Life & { kind: "spark"; vx: number; vy: number; size: number; warm: boolean }
/** Twinkles around the won coin. */
type Glint = Life & { kind: "glint"; x: number; y: number; size: number }
/** A plain gold disc, never the coin that was won. Layer 2 is the closest. */
export type FallingCoin = Life & {
  kind: "coin"
  layer: 0 | 1 | 2
  x: number
  drift: number
  size: number
  speed: number
  /** Thrown out from behind the won coin (px/ms), where others fall from the top of the page. */
  thrown?: { vx: number; vy: number; pull: number }
  /** Gone before it has left the page. */
  cut: boolean
  turn: number
  spin: number
  lean: number
}
export type Particle = Mote | Spark | Glint | FallingCoin

/** How a coin of each layer falls: its size against a stage 390 px wide, and how long it takes from top to bottom. */
const layers = [
  { size: 11, fall: 2500, share: 0.35 },
  { size: 19, fall: 1750, share: 0.4 },
  { size: 32, fall: 1150, share: 0.25 },
] as const
const sparkDrag = 420
/** A name appears within this long, and takes this many pixels around it to itself. */
const nameTakes = 200
const nameMargin = 16

export function shower(tier: TierId, stage: Stage, seed: number): Particle[] {
  const table: Fanfare = fanfares[tier]
  const { hush, hits, dip, afterglow, end, particles } = table
  const random = seededRandom(seed)
  const between = (from: number, to: number) => from + (to - from) * random()
  const scale = clamp(Math.min(stage.width, stage.height) / 390, 1, 1.7)
  const all: Particle[] = []

  // Each place in the light is taken by one mote after another, so no more than `places` ever show at once.
  const places = Math.round(particles.all * 0.85)
  for (let place = 0; place < places; place++) {
    // They thicken as the light grows.
    for (let born = 120 + (hush - 500) * (place / places) ** 1.4; ;) {
      const life = between(420, 760)
      if (born + life > hush + 40) break
      all.push({
        kind: "mote",
        born,
        life,
        angle: between(0, Math.PI * 2),
        distance: between(0.7, 1.35) * Math.min(stage.width, stage.height) * 0.62,
        size: between(1.2, 3) * scale,
      })
      born += life + between(20, 200)
    }
  }

  const glints = Math.round((particles.all - particles.coins) * 0.2)
  // Most sparks are out before all the coins are there.
  const sparks = particles.all - Math.round(particles.coins * 0.7) - glints
  for (const [i, hit] of hits.entries()) {
    const over = hits[i + 1] ?? end
    /** The second, larger hit throws coins out of the light, and brings the close ones closer. */
    const larger = i > 0
    for (let n = 0; n < sparks; n++) {
      const angle = between(0, Math.PI * 2)
      // Few are fast. They leave from the rim of the coin.
      const speed = (0.25 + random() ** 1.8 * 1.25) * scale
      all.push({
        kind: "spark",
        born: hit,
        life: Math.min(between(650, 1700), over - hit),
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 0.12 * scale,
        size: between(1, 2.8) * scale,
        warm: random() < 0.6,
      })
    }

    const stop = i + 1 < hits.length ? dip! : afterglow
    for (let place = 0; place < glints; place++)
      for (let born = hit + 260 + between(0, 700); born < stop;) {
        const life = Math.min(between(420, 900), over - born)
        const size = between(6, 15) * scale
        const angle = between(0, Math.PI * 2)
        const distance = stage.radius * between(1.04, 1.5)
        const [x, y] = [Math.cos(angle) * distance, Math.sin(angle) * distance]
        // Its rays reach `size` to every side.
        if (nameGap(stage, stage.x + x, stage.y + y, size * 2) > 0)
          all.push({ kind: "glint", born, life, x, y, size })
        born += life + between(60, 500)
      }

    // A Grail starts with as many coins as a Rare, and saves the rest for its second hit.
    const coins = i + 1 < hits.length ? fanfares.rare.particles.coins : particles.coins
    for (let place = 0; place < coins; place++) {
      const share = (place + 0.5) / coins
      const far = layers[0].share * (larger ? 0.55 : 1)
      const layer = share < far ? 0 : share < far + layers[1].share ? 1 : 2
      const { size, fall } = layers[layer]
      let throwing = larger && place % 5 < 3
      let born = throwing
        ? hit + between(0, 1) ** 2 * 600
        : hit + 60 + between(0, 1) ** 1.3 * Math.min(fall, stop - hit)
      for (let n = 0; born < stop; n++) {
        const speed = between(0.88, 1.14)
        const width = size * between(0.86, 1.14) * (larger && layer === 2 ? 1.4 : 1) * scale
        const thrown = throwing ? toss(between, scale) : undefined
        const falls = thrown ? landing(thrown, stage.height - stage.y + width) : fall / speed
        all.push({
          kind: "coin",
          layer,
          born,
          life: Math.min(falls, over - born),
          cut: falls > over - born,
          // The golden ratio spreads coins that follow each other evenly over the page, without columns or gaps.
          x: ((place * 0.618 + n * 0.382 + between(0, 0.06)) % 1) * stage.width,
          drift: between(-14, 14) * scale,
          size: width,
          speed: speed / fall,
          turn: between(0, Math.PI * 2),
          spin: between(0.006, 0.013) * (random() < 0.5 ? -1 : 1),
          lean: between(-0.6, 0.6),
          ...(thrown && { thrown }),
        })
        throwing = false
        born += falls + between(20, 160)
      }
    }
  }
  return all.sort((a, b) => a.born - b.born)
}

function toss(between: (from: number, to: number) => number, scale: number) {
  const angle = between(0, Math.PI * 2)
  const force = between(0.2, 0.85) * scale
  return {
    vx: Math.cos(angle) * force,
    vy: Math.sin(angle) * force + 0.1 * scale,
    pull: between(0.0003, 0.0009) * scale,
  }
}

/** How long a thrown coin takes to fall `depth` below where it started. */
const landing = ({ vy, pull }: { vy: number; pull: number }, depth: number) =>
  (-vy + Math.sqrt(vy * vy + 2 * pull * depth)) / pull

/** From the edge of something `size` wide to the edge of the name. Zero or less where they touch. */
function nameGap({ name, x: middle }: Stage, x: number, y: number, size: number) {
  if (!name) return Infinity
  const beside = Math.abs(x - middle) - name.width / 2
  const above = Math.abs(y - name.top - name.height / 2) - name.height / 2
  const away = beside > 0 && above > 0 ? Math.hypot(beside, above) : Math.max(beside, above)
  return away - size / 2
}

/** What flies past the name goes out on its way to it, and is back once it has passed. `shown` is how far the name is there. */
const clearOfName = (stage: Stage, { x, y, size, alpha }: Place, shown: number): Place => ({
  x,
  y,
  size,
  alpha: alpha * (1 - shown * (1 - clamp(nameGap(stage, x, y, size) / nameMargin, 0, 1))),
})

export type Place = { x: number; y: number; size: number; alpha: number }
/** Where it is at `now`, or nothing while it is not there to be seen. `named` is when the name of the tier appears. */
export function placeOf(
  particle: Particle,
  now: number,
  stage: Stage,
  named: number,
): Place | undefined {
  const place = pathOf(particle, now, stage)
  if (!place) return
  const seen = clearOfName(stage, place, clamp((now - named) / nameTakes + 1, 0, 1))
  return seen.alpha > 0 ? seen : undefined
}

function pathOf(particle: Particle, now: number, stage: Stage): Place | undefined {
  const age = now - particle.born
  if (age < 0 || age >= particle.life) return
  const t = age / particle.life
  switch (particle.kind) {
    case "mote": {
      const left = 1 - t ** 2.4
      const angle = particle.angle + 1.1 * t * t
      return {
        x: stage.x + Math.cos(angle) * particle.distance * left,
        y: stage.y + Math.sin(angle) * particle.distance * left,
        size: particle.size * (0.5 + 0.5 * left),
        alpha: Math.min(1, t * 4) * 0.95,
      }
    }
    case "spark": {
      const way = sparkDrag * (1 - Math.exp(-age / sparkDrag))
      const { vx, vy, size } = particle
      const rim = (stage.radius * 0.9) / Math.hypot(vx, vy)
      return {
        x: stage.x + vx * (rim + way),
        y: stage.y + vy * (rim + way) + 0.00022 * age * age,
        size,
        alpha: (1 - t) ** 1.3,
      }
    }
    case "glint":
      return {
        x: stage.x + particle.x,
        y: stage.y + particle.y,
        size: particle.size * Math.sin(Math.PI * t),
        alpha: 0.95,
      }
    case "coin": {
      const { size, speed, x, drift, thrown, cut } = particle
      const alpha =
        [0.5, 0.9, 1][particle.layer]! * (cut ? Math.min(1, (particle.life - age) / 160) : 1)
      if (thrown)
        return {
          x: stage.x + thrown.vx * age,
          y: stage.y + thrown.vy * age + (thrown.pull / 2) * age * age,
          size,
          alpha,
        }
      const fallen = age * speed
      return {
        x: x + drift * fallen,
        y: -size + (stage.height + 2 * size) * (0.85 * fallen + 0.15 * fallen * fallen),
        size,
        alpha,
      }
    }
  }
}
