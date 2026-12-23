import { expect, test } from "bun:test"

import {
  choreography,
  hitScale,
  hitStop,
  type Part,
} from "../src/edition/pack-opening/choreography"
import { fanfares, type Fanfare } from "../src/edition/pack-opening/fanfare"
import { placeOf, shower, type Stage } from "../src/edition/pack-opening/shower"
import { tiers, type TierId } from "../src/gacha/prizes"

const light = { from: "translate3d(0,300px,0)", to: "translate3d(0,310px,0)", size: 0.5 }
// Lowest first.
const ranked: TierId[] = ["common", "scarce", "rare", "grail"]
const table = (tier: TierId): Fanfare => fanfares[tier]
const stops = (tier: TierId, part: Part, property: "opacity" | "transform") =>
  choreography(tier, light).find(
    (track) => track.part === part && track.stops[0]![property] !== undefined,
  )!.stops

test("a higher tier climbs further and gets more of everything", () => {
  expect([...tiers].map(({ id }) => id).sort()).toEqual([...ranked].sort())
  for (const [i, tier] of ranked.entries()) {
    const { steps, hits, hush, end, shake, particles } = table(tier)
    expect(steps).toHaveLength(i + 1)
    const gaps = steps.slice(1).map((at, n) => at - steps[n]!)
    expect(gaps).toEqual([...gaps].sort((a, b) => b - a))
    expect(hush).toBeGreaterThan(steps.at(-1)!)
    const below = ranked[i - 1]
    if (!below) continue
    const less = table(below)
    expect(hits[0] - hush).toBeGreaterThan(less.hits[0] - less.hush)
    expect(end - hits[0]).toBeGreaterThan(less.end - less.hits[0])
    expect(shake.width).toBeGreaterThan(less.shake.width)
    expect(particles.all).toBeGreaterThan(less.particles.all)
    expect(particles.coins).toBeGreaterThan(less.particles.coins)
  }
})

for (const tier of ranked) {
  const { hits, hush, name, dip, end } = table(tier)

  test(`${tier}: the coin lands on the hit, freezes, then settles to its own size`, () => {
    const coin = stops(tier, "coin", "transform")
    for (const hit of hits) {
      const landed = coin.filter(({ at }) => at >= hit && at <= hit + hitStop)
      expect(landed.map(({ at }) => at)).toEqual([hit, hit + hitStop])
      for (const { transform } of landed) expect(transform).toBe(`scale(${hitScale.toFixed(3)})`)
    }
    expect(coin.at(-1)!.transform).toBe("scale(1.000)")
    // Halfway through the hush the light is gone, and the coin shows only when it is about to land.
    const [coming] = stops(tier, "coin", "opacity")
    const middle = (fanfares[tier].hush + hits[0]) / 2
    expect(coming!.opacity).toBe(0)
    expect(coming!.at).toBeGreaterThan(middle)
    expect(hits[0] - coming!.at).toBeLessThanOrEqual(80)
    expect(stops(tier, "orb", "opacity").at(-1)!).toMatchObject({ opacity: 0 })
    expect(stops(tier, "orb", "opacity").at(-1)!.at).toBeLessThan(middle)
  })

  test(`${tier}: the page brightens at most once in 400 ms and never while it is hushed`, () => {
    // The tear itself lights the page at 0.
    const flashes = [
      0,
      ...stops(tier, "blast", "opacity")
        .filter(({ at, opacity }, i, all) => i && all[i - 1]!.at === at && opacity! > 0)
        .map(({ at }) => at),
    ]
    expect(flashes).toEqual([0, ...hits])
    for (const [i, at] of flashes.slice(1).entries())
      expect(at - flashes[i]!).toBeGreaterThanOrEqual(400)
    for (const quiet of [
      [hush, hits[0]],
      [dip, hits[1]],
    ] as const) {
      if (quiet[0] === undefined) continue
      const dark = stops(tier, "dim", "opacity").filter(
        ({ at, opacity }) => at > quiet[0]! && at <= quiet[1]! && opacity! > 0.5,
      )
      expect(dark).toHaveLength(2)
    }
  })

  test(`${tier}: every part has its keyframes in order and is done when the coin leaves`, () => {
    for (const { part, stops: frames } of choreography(tier, light)) {
      const times = frames.map(({ at }) => at)
      expect(times, part).toEqual([...times].sort((a, b) => a - b))
      expect(times.at(-1)!, part).toBeLessThanOrEqual(end)
    }
    expect(name).toBeGreaterThan(hits.at(-1)!)
  })

  for (const stage of [
    { width: 390, height: 844, x: 195, y: 312, radius: 105 },
    { width: 1440, height: 900, x: 720, y: 369, radius: 150 },
  ] satisfies Stage[])
    test(`${tier}: stays within its particles and off the won coin at ${stage.width}px`, () => {
      const limit = table(tier).particles
      const all = shower(tier, stage, 201)
      let most = 0
      let coins = 0
      for (let now = 0; now <= end; now += 20) {
        const shown = all.flatMap((particle) => {
          const place = placeOf(particle, now, stage)
          return place ? [{ particle, place }] : []
        })
        const falling = shown.filter(({ particle }) => particle.kind === "coin")
        most = Math.max(most, shown.length)
        coins = Math.max(coins, falling.length)
        for (const { particle, place } of falling)
          if (particle.kind === "coin" && particle.layer > 0)
            expect(Math.abs(place.x - stage.x) + 1).toBeGreaterThan(stage.radius)
      }
      expect(most).toBeLessThanOrEqual(limit.all)
      expect(coins).toBeLessThanOrEqual(limit.coins)
      // The limits are there to be used.
      expect(most).toBeGreaterThan(limit.all * 0.7)
      expect(coins).toBeGreaterThanOrEqual(limit.coins * 0.7)
    })
}

test("only the Grail breaks into colours and hits twice, and its name waits for the second hit", () => {
  for (const tier of ranked) {
    const parts = new Set(choreography(tier, light).map(({ part }) => part))
    expect(parts.has("prism")).toBe(tier === "grail")
    expect(parts.has("rainbow")).toBe(tier === "grail")
    expect(table(tier).hits).toHaveLength(tier === "grail" ? 2 : 1)
  }
  expect(fanfares.grail.name).toBeGreaterThan(fanfares.grail.hits[1])
})
