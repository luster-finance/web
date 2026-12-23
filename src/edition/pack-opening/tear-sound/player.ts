// Plays what the engine asks for. The only file here that touches Web Audio.
import { restFade, type Sound, type Voice } from "./engine"
import type { Material } from "./material"

const hushSeconds = 0.01
/** A fade this close may have begun on the audio thread, which runs ahead of `currentTime`. */
const fadeMargin = 0.003
/** Past this the two clocks have parted, because the context was suspended or the page slept. */
const clockSlip = 0.025
const clockSink = 0.0001

export type TearPlayer = {
  play(voices: Voice[]): void
  /** Fades what is sounding and drops what is still to come. Resolves when it is silent. */
  hush(): Promise<void>
}

/** `now` is the clock of the voices, in ms. */
export function tearPlayer(
  context: AudioContext,
  material: Material,
  onPlay?: (sound: Sound, at: number, asked: number) => void,
  now = () => performance.now(),
): TearPlayer {
  const buffer = (samples: Float32Array<ArrayBuffer>) => {
    const result = context.createBuffer(1, samples.length, material.sampleRate)
    result.copyToChannel(samples, 0)
    return result
  }
  const through = (target: AudioNode) => {
    const gain = context.createGain()
    gain.connect(target)
    return gain
  }
  const grains = material.grains.map(buffer)
  const rips = material.rips.map(buffer)
  let output = through(context.destination)
  /** The grains go through here, so that they fade together when the finger rests. */
  let bus = through(output)
  let restsAt = Infinity
  let clock = -Infinity

  /** Seconds from `now` to the audio clock. `currentTime` moves in steps and trails the real time, so the furthest
   * ahead is the closest. It sinks a little each time, in case the clocks drift. */
  function clockOffset() {
    const offset = context.currentTime - now() / 1000
    clock = clock - offset > clockSlip ? offset : Math.max(offset, clock - clockSink)
    return clock
  }

  function rest(at: number) {
    // What a fade has begun to take away stays away. The sounds to come get a bus of their own.
    if (context.currentTime >= restsAt - fadeMargin) bus = through(output)
    restsAt = at
    bus.gain.cancelScheduledValues(context.currentTime)
    bus.gain.setValueAtTime(1, at)
    bus.gain.linearRampToValueAtTime(0, at + restFade / 1000)
  }

  return {
    play(voices) {
      if (!voices.length) return
      const offset = clockOffset()
      for (const voice of voices) {
        const asked = offset + voice.at / 1000
        const at = Math.max(asked, context.currentTime)
        if (voice.sample === "rest") {
          rest(at)
          continue
        }
        const isRip = voice.sample === "rip"
        const source = context.createBufferSource()
        const gain = through(isRip ? output : bus)
        source.buffer =
          voice.sample === "rip" ? rips[Math.floor(voice.take * rips.length)] : grains[voice.sample]
        source.playbackRate.value = voice.rate
        gain.gain.value = voice.gain
        source.connect(gain)
        source.start(at)
        onPlay?.(voice, at, asked)
      }
    },
    async hush() {
      const fading = output
      output = through(context.destination)
      bus = through(output)
      const { currentTime } = context
      fading.gain.setValueAtTime(1, currentTime)
      fading.gain.linearRampToValueAtTime(0, currentTime + hushSeconds)
      // One more step of `currentTime`, which the fade has to reach before the context may stop.
      await new Promise((resolve) => setTimeout(resolve, hushSeconds * 1000 + 20))
      fading.disconnect()
    },
  }
}
