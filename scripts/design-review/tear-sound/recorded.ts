// Material B: the same grains cut out of recordings of packets and foil (SOURCES.md), packed into one file.
import {
  grainCount,
  grainSeconds,
  levelGrain,
  ripSeconds,
  scaleToPeak,
  type Material,
} from "./material"

/** A click opens the file and tells where the grains are: decoders add a different silence in front of an m4a. */
export const markerSeconds = 0.03
export const slotSeconds = 0.045

export function recorded(
  sheet: Float32Array,
  sampleRate: number,
): { material: Material; steps: Iterable<void> } {
  const material: Material = { sampleRate, grains: [], rip: new Float32Array(0) }
  const cut = (index: number, seconds: number) => {
    const start = marker + Math.round(index * slotSeconds * sampleRate)
    return sheet.slice(start, start + Math.ceil(seconds * sampleRate))
  }
  const marker = sheet.findIndex((sample) => Math.abs(sample) > 0.3)
  if (marker === -1) throw new Error("No marker in the recorded grains")

  function* steps() {
    for (let i = 0; i < grainCount; i++) {
      material.grains.push(levelGrain(cut(i + 1, grainSeconds), sampleRate))
      yield
    }
    material.rip = scaleToPeak(cut(grainCount + 1, ripSeconds))
    yield
  }
  return { material, steps: steps() }
}
