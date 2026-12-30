import type { TierId } from "../../gacha/prizes"

/**
 * When everything after the tear happens, in milliseconds from T0, the moment the seal gives way. The picture reads this
 * table, and so does scripts/reveal-sound, which renders the sound files. A changed time needs new files.
 */
export type Fanfare = {
  /** The light grows and brightens by one step at each. There are as many as the tier is high. */
  steps: readonly number[]
  /** The light draws in, the page darkens and the sound stops, until the first hit. */
  hush: number
  /** The coin slams down on the first (T1). Only the Grail has a second, larger one. */
  hits: readonly [number, ...number[]]
  /** Before a second hit, sound and light fall away from here on. */
  dip?: number
  /** The name of the tier appears. */
  name: number
  /** The light starts to settle. */
  afterglow: number
  /** The coin leaves for the result. */
  end: number
  /** What one hit does to the stage: the widest swing (px) and how long it takes to settle (ms). */
  shake: { width: number; duration: number }
  /** The most particles on screen at once, and how many of those are falling coins. */
  particles: { all: number; coins: number }
  /** How strong each layer of turning rays gets. */
  rays: readonly number[]
  halo: number
  /** One pattern (ms) per hit. */
  vibration: readonly number[]
}

export const fanfares = {
  common: {
    steps: [520],
    hush: 1180,
    hits: [1300],
    name: 1640,
    afterglow: 2700,
    end: 3600,
    shake: { width: 3, duration: 180 },
    particles: { all: 40, coins: 6 },
    rays: [0.4],
    halo: 0.75,
    vibration: [12],
  },
  scarce: {
    steps: [520, 1020],
    hush: 1440,
    hits: [1600],
    name: 2240,
    afterglow: 3400,
    end: 4400,
    shake: { width: 5, duration: 260 },
    particles: { all: 70, coins: 14 },
    rays: [0.62],
    halo: 0.85,
    vibration: [18],
  },
  rare: {
    steps: [520, 1120, 1580],
    hush: 1980,
    hits: [2200],
    name: 3180,
    afterglow: 4900,
    end: 6400,
    shake: { width: 8, duration: 380 },
    particles: { all: 140, coins: 40 },
    rays: [0.75, 0.5],
    halo: 0.95,
    vibration: [25, 40, 40],
  },
  grail: {
    steps: [520, 1300, 1940, 2440],
    hush: 3050,
    hits: [3400, 5600],
    dip: 5300,
    name: 5660,
    afterglow: 8600,
    end: 10_500,
    shake: { width: 12, duration: 520 },
    particles: { all: 260, coins: 190 },
    rays: [0.95, 0.7],
    halo: 1,
    vibration: [40, 60, 40],
  },
} as const satisfies Record<TierId, Fanfare>

/** The sound fades over this long while the coin travels to the result. Each file lasts until then. */
export const soundTail = 400
