// Takes the pieces out of recorded.m4a. SOURCES.md lists the recordings they come from.
import {
  grainCount,
  grainGroups,
  grainSeconds,
  ripCount,
  ripSeconds,
  type Material,
} from "./material"

/** A click opens the file and tells where the pieces are: decoders add a different silence in front of an m4a. */
export const markerSeconds = 0.03
export const slotSeconds = 0.08

/** Where a piece starts, in seconds after the click. */
export const grainStart = (index: number) => (index + 1) * slotSeconds
export const ripStart = (index: number) => grainStart(grainCount) + index * (ripSeconds + 0.02)

const peakOf = (samples: Float32Array) =>
  samples.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0)

/** Drops the silence behind a piece and brings both ends to exactly 0, which the file does not keep. */
function trim(samples: Float32Array<ArrayBuffer>, sampleRate: number) {
  const quiet = peakOf(samples) / 1000
  let length = samples.length
  while (length > 1 && Math.abs(samples[length - 1]) < quiet) length--
  const rise = sampleRate * 0.0005
  const fall = sampleRate * 0.002
  return samples
    .slice(0, length)
    .map((sample, i) => sample * Math.min(1, i / rise, (length - 1 - i) / fall))
}

const scale = (samples: Float32Array<ArrayBuffer>, gain: number) =>
  samples.map((sample) => sample * gain)

export function recorded(
  sheet: Float32Array<ArrayBuffer>,
  sampleRate: number,
): { material: Material; steps: Iterable<void> } {
  const material: Material = { sampleRate, grains: [], rips: [] }
  const marker = sheet.findIndex((sample) => Math.abs(sample) > 0.3)
  if (marker === -1) throw new Error("No marker in the recorded sounds")
  const cut = (from: number, seconds: number) => {
    const start = marker + Math.round(from * sampleRate)
    return trim(sheet.slice(start, start + Math.ceil(seconds * sampleRate)), sampleRate)
  }

  function* steps() {
    const size = grainCount / grainGroups
    for (let group = 0; group < grainGroups; group++) {
      const grains: Float32Array<ArrayBuffer>[] = []
      for (let i = 0; i < size; i++) {
        grains.push(cut(grainStart(group * size + i), grainSeconds + 0.001))
        yield
      }
      const level = Math.exp(
        grains.reduce((total, grain) => total + Math.log(peakOf(grain)), 0) / size,
      )
      for (const grain of grains) {
        const peak = peakOf(grain)
        // At most 6 dB from the others, on either side.
        material.grains.push(scale(grain, Math.min(2, Math.max(0.5, peak / level)) / peak))
      }
      yield
    }
    for (let i = 0; i < ripCount; i++) {
      const rip = cut(ripStart(i), ripSeconds)
      material.rips.push(scale(rip, 1 / peakOf(rip)))
      yield
    }
  }
  return { material, steps: steps() }
}
