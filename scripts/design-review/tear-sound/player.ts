// Plays what the engine asks for. The only file here that touches Web Audio.
import type { Voice } from "./engine"
import { gainOf, type Material } from "./material"

const fadeSeconds = 0.01
/** Past this the two clocks have parted, because the context was suspended or the page slept. */
const clockSlip = 0.025
const clockSink = 0.0001

export type TearPlayer = {
  play(voices: Voice[]): void
  /** Fades what is sounding and drops what is still to come. Resolves when it is silent. */
  hush(): Promise<void>
}

/** When a sound that starts at `at` (seconds) is at its peak, starts to fall, and is silent. */
export function envelope({ attack, length, release }: Voice, at: number) {
  const full = at + attack / 1000
  const end = at + length / 1000
  // A grain falls as soon as it peaks. Rounding can put the fall a hair before the peak, and Web Audio then drops the rise.
  return { full, fall: Math.max(full, end - release / 1000), end }
}

/** `now` is the clock of the voices, in ms. */
export function tearPlayer(
  context: AudioContext,
  material: Material,
  onPlay?: (voice: Voice, at: number, asked: number) => void,
  now = () => performance.now(),
): TearPlayer {
  const buffer = (samples: Float32Array<ArrayBuffer>) => {
    const result = context.createBuffer(1, samples.length, material.sampleRate)
    result.copyToChannel(samples, 0)
    return result
  }
  const filter = (type: "lowpass" | "highpass", frequency: number) => {
    const result = context.createBiquadFilter()
    result.type = type
    result.frequency.value = frequency
    result.Q.value = flatQ
    return result
  }
  const grains = material.grains.map(({ samples }) => buffer(samples))
  const rip = buffer(material.rip)
  let output = context.createGain()
  output.connect(context.destination)
  let clock = -Infinity

  /** Seconds from `now` to the audio clock. `currentTime` moves in steps and trails the real time, so the furthest
   * ahead is the closest. It sinks a little each time, in case the clocks drift. */
  function clockOffset() {
    const offset = context.currentTime - now() / 1000
    clock = clock - offset > clockSlip ? offset : Math.max(offset, clock - clockSink)
    return clock
  }

  return {
    play(voices) {
      if (!voices.length) return
      const offset = clockOffset()
      for (const voice of voices) {
        const asked = offset + voice.at / 1000
        const at = Math.max(asked, context.currentTime)
        const source = context.createBufferSource()
        const gain = context.createGain()
        const peak = gainOf(voice, material)
        const { full, fall, end } = envelope(voice, at)
        source.buffer = voice.sample === "rip" ? rip : grains[voice.sample]
        source.playbackRate.value = voice.rate
        gain.gain.setValueAtTime(0, at)
        gain.gain.linearRampToValueAtTime(peak, full)
        gain.gain.setValueAtTime(peak, fall)
        gain.gain.linearRampToValueAtTime(0, end)
        if (voice.cutoff === null) source.connect(gain)
        else {
          const low = filter("lowpass", voice.cutoff)
          source.connect(low).connect(filter("highpass", voice.floor)).connect(gain)
        }
        gain.connect(output)
        source.start(at)
        source.stop(end)
        onPlay?.(voice, at, asked)
      }
    },
    async hush() {
      const fading = output
      output = context.createGain()
      output.connect(context.destination)
      const { currentTime } = context
      fading.gain.setValueAtTime(1, currentTime)
      fading.gain.linearRampToValueAtTime(0, currentTime + fadeSeconds)
      // One more step of `currentTime`, which the fade has to reach before the context may stop.
      await new Promise((resolve) => setTimeout(resolve, fadeSeconds * 1000 + 20))
      fading.disconnect()
    },
  }
}

/** Web Audio reads the Q of a low-pass and a high-pass in decibels. This is 0.71: no peak at the cutoff. */
export const flatQ = -3
