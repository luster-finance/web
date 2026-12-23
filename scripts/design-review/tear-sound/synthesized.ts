// Material A. A film tears as a run of tiny breaks: each one is a click that dies within a millisecond or two, and the
// sheet around it rattles for a little longer. Noise only, so nothing in it has a pitch.
import { seededRandom } from "./engine"
import {
  biquad,
  dim,
  grainCount,
  grainSeconds,
  levelGrain,
  ripBreaks,
  ripSeconds,
  scaleToPeak,
  type Material,
} from "./material"

const seed = 198

export function synthesized(sampleRate: number): { material: Material; steps: Iterable<void> } {
  const random = seededRandom(seed)
  const between = (from: number, to: number) => from + (to - from) * random()
  const noise = () => random() * 2 - 1
  const material: Material = {
    sampleRate,
    grains: [],
    rip: new Float32Array(0),
  }

  /** The level of each sample: one jump per break, dying away until the next. */
  function crackle(length: number, breaks: { at: number; level: number; decay: number }[]) {
    const levels = new Float32Array(length)
    for (const { at, level, decay } of breaks) {
      const start = Math.round(at * sampleRate)
      const end = Math.min(length, start + Math.ceil(decay * 7 * sampleRate))
      for (let i = start; i < end; i++)
        levels[i] += level * Math.exp((start - i) / (decay * sampleRate))
    }
    return levels
  }

  function grain() {
    const samples = new Float32Array(Math.ceil(grainSeconds * sampleRate))
    const breaks = [{ at: 0, level: 1, decay: between(0.0004, 0.0012) }]
    const more = Math.floor(between(1, 5))
    for (let i = 0; i < more; i++)
      breaks.push({
        at: between(0.0008, 0.009),
        level: between(0.2, 0.7),
        decay: between(0.0003, 0.001),
      })
    breaks.push({ at: 0, level: between(0.12, 0.3), decay: between(0.003, 0.007) })
    const levels = crackle(samples.length, breaks)
    const high = biquad("highpass", between(1300, 2200), 0.7, sampleRate)
    const low = biquad("lowpass", between(10_000, 13_000), 0.7, sampleRate)
    const color = biquad("bandpass", between(2500, 7000), 0.8, sampleRate)
    const body = biquad("bandpass", between(560, 820), 1.2, sampleRate)
    for (let i = 0; i < samples.length; i++) {
      const source = noise() * levels[i]
      const bright = low(high(source))
      samples[i] = bright * 0.6 + color(bright) * 0.9 + body(source) * bodyLevel
    }
    return levelGrain(samples, sampleRate)
  }

  function rip() {
    const samples = new Float32Array(Math.ceil(ripSeconds * sampleRate))
    const breaks = ripBreaks(random).map(({ at, level }) => ({
      at,
      level,
      decay: between(0.0006, 0.002) * (1 + at / ripSeconds),
    }))
    const levels = crackle(samples.length, breaks)
    const high = biquad("highpass", 1500, 0.7, sampleRate)
    const body = biquad("bandpass", 700, 1.2, sampleRate)
    for (let i = 0; i < samples.length; i++) {
      const source = noise() * levels[i]
      samples[i] = high(source) + body(source) * bodyLevel
    }
    material.rip = scaleToPeak(dim(samples, sampleRate, [11_000, 4200, 2200]))
  }

  function* steps() {
    for (let i = 0; i < grainCount; i++) {
      material.grains.push(grain())
      yield
    }
    rip()
    yield
  }
  return { material, steps: steps() }
}

/** The crinkle of the sheet under the breaks. */
const bodyLevel = 0.24
