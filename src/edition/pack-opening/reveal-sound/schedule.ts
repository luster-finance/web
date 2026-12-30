// When the sound of a reveal starts, on the clock of the AudioContext. It knows nothing about the page or Web Audio.
import { leadIn, markerLevel } from "./file"

/** A sound that joins late rises over this long (s). */
export const joinRise = 0.03
/** The first moment the audio thread can still be told about (s). */
const notice = 0.005
/** Past this (s) the browser's report of what is coming out of the speaker is not believed. */
const longestLatency = 1

/** Seconds into a decoded file at which T0 is. */
export function startOf(samples: Float32Array, sampleRate: number) {
  const marker = samples
    .subarray(0, Math.round(sampleRate * 0.2))
    .findIndex((sample) => Math.abs(sample) > markerLevel / 2)
  if (marker === -1) throw new Error("No marker in the reveal sound")
  return marker / sampleRate + leadIn
}

/**
 * Add this to a time of `performance.now()` (s) for the time to schedule a sound at, so that it is heard then: what is
 * scheduled now comes out only after the output latency, which a Bluetooth speaker makes long.
 */
export function heardOffset(
  clock: { currentTime: number; now: number; latency: number },
  output?: { contextTime?: number; performanceTime?: number },
) {
  const estimate = clock.currentTime - clock.latency - clock.now
  if (!output?.performanceTime || output.contextTime === undefined) return estimate
  const reported = output.contextTime - output.performanceTime / 1000
  const ahead = clock.currentTime - clock.now - reported
  return ahead >= -0.05 && ahead < longestLatency ? reported : estimate
}

/** How to start so that the sound is where the picture is. Nothing, when the picture is past its end. */
export function join(start: number, currentTime: number, duration: number) {
  const earliest = currentTime + notice
  if (start >= earliest) return { when: start, offset: 0, rise: 0 }
  const offset = earliest - start
  return offset < duration ? { when: earliest, offset, rise: joinRise } : undefined
}
