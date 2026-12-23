// What a grain is made of. Both materials give the player the same thing: short samples with their
// strongest moment at the start, so that a shorter or longer envelope can be laid over them.
import { feels, type Voice } from "./engine"

export type Grain = {
  samples: Float32Array<ArrayBuffer>
  /** Brings the grain to a peak of 1 at each speed of `feels`. */
  gains: number[]
}

export type Material = {
  sampleRate: number
  grains: Grain[]
  /** The closing rip, already shaped from start to silence. */
  rip: Float32Array<ArrayBuffer>
}

export const grainCount = 32
/** Longest sound of a grain is 17.5 ms. Played at the fastest rate it reads 21 ms. */
export const grainSeconds = 0.024
export const ripSeconds = 0.21

/** The biquad low-pass, high-pass and band-pass of the Web Audio specification, as one pass over samples. */
export function biquad(
  type: "lowpass" | "highpass" | "bandpass",
  frequency: number,
  q: number,
  sampleRate: number,
) {
  const w = (2 * Math.PI * Math.min(frequency, sampleRate * 0.49)) / sampleRate
  const cos = Math.cos(w)
  const alpha = Math.sin(w) / (2 * q)
  const a0 = 1 + alpha
  const [b0, b1, b2] =
    type === "lowpass"
      ? [(1 - cos) / 2, 1 - cos, (1 - cos) / 2]
      : type === "highpass"
        ? [(1 + cos) / 2, -1 - cos, (1 + cos) / 2]
        : [alpha, 0, -alpha]
  let x1 = 0
  let x2 = 0
  let y1 = 0
  let y2 = 0
  return (x: number) => {
    const y = (b0 * x + b1 * x1 + b2 * x2 + 2 * cos * y1 - (1 - alpha) * y2) / a0
    x2 = x1
    x1 = x
    y2 = y1
    y1 = y
    return y
  }
}

/**
 * The filters of a tear take more off some grains than off others. This measures each grain the way it will sound at
 * the three speeds the engine knows, so that the engine's peak is what comes out.
 */
export function levelGrain(samples: Float32Array<ArrayBuffer>, sampleRate: number): Grain {
  const gains = feels.map(([, { floor, cutoff, length, attack }]) => {
    const low = biquad("lowpass", cutoff, 0.71, sampleRate)
    const high = biquad("highpass", floor, 0.71, sampleRate)
    const rise = (attack / 1000) * sampleRate
    const end = (length / 1000) * sampleRate
    let peak = 0
    for (let i = 0; i < end; i++) {
      const envelope = Math.min(1, i / rise, (end - i) / (end - rise))
      peak = Math.max(peak, Math.abs(high(low(samples[i]))) * envelope)
    }
    return 1 / Math.max(peak, 1e-3)
  })
  return { samples, gains }
}

/** What to multiply a sample with to give `voice` its peak. */
export function gainOf({ peak, cutoff, sample }: Voice, { grains }: Material) {
  if (sample === "rip" || cutoff === null) return peak
  const { gains } = grains[sample]
  const after = feels.findIndex(([, feel]) => feel.cutoff >= cutoff)
  if (after <= 0) return peak * gains[0]
  const from = feels[after - 1][1].cutoff
  const t = Math.log(cutoff / from) / Math.log(feels[after][1].cutoff / from)
  return peak * gains[after - 1] ** (1 - t) * gains[after] ** t
}

export function scaleToPeak(samples: Float32Array<ArrayBuffer>) {
  let peak = 0
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample))
  return peak ? samples.map((sample) => sample / peak) : samples
}

/** When the film breaks during the closing rip (seconds): dense and loud at first, then further apart and softer. */
export function ripBreaks(random: () => number) {
  const breaks: { at: number; level: number }[] = []
  for (let at = 0; at < ripSeconds * 0.92;) {
    const t = at / ripSeconds
    breaks.push({ at, level: (0.35 + 0.65 * random()) * (1 - t) ** 1.3 })
    at += (0.0004 + 0.0012 * random()) * (1 + 6 * t)
  }
  return breaks
}

/** Turns the light down over the samples: a low-pass that closes from bright to dull. */
export function dim(samples: Float32Array<ArrayBuffer>, sampleRate: number, cutoffs: number[]) {
  const shades = cutoffs.map((cutoff) => biquad("lowpass", cutoff, 0.71, sampleRate))
  return samples.map((sample, i) => {
    const position = (i / samples.length) * (shades.length - 1)
    const from = Math.floor(position)
    const values = shades.map((shade) => shade(sample))
    return values[from] + (values[from + 1] - values[from]) * (position - from)
  })
}
