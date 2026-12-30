// What the tear is played from: pieces of recordings, each already shaped from silence to silence.

export type Material = {
  sampleRate: number
  /** Three groups of equal size, one after the other: recorded at a slow, a normal and a fast tear. In each group the
   * peaks average 1 and keep the differences they have in the recording. */
  grains: Float32Array<ArrayBuffer>[]
  /** Tears that go on without a gap, each with a peak of 1. */
  rips: Float32Array<ArrayBuffer>[]
}

export const grainGroups = 3
export const grainCount = 36
/** No grain is longer than this. */
export const grainSeconds = 0.07
export const ripCount = 2
/** Seconds each rip takes in the file, silence included. */
export const ripSeconds = 0.36
