// Plays the one file of the tier that was drawn. The only file here that touches Web Audio.
import type { TierId } from "../../../gacha/prizes"
import { soundTail } from "../fanfare"
import { heardOffset, join, startOf } from "./schedule"

const stopSeconds = 0.012

const files: Record<TierId, () => URL> = {
  common: () => new URL("./common.m4a", import.meta.url),
  scarce: () => new URL("./scarce.m4a", import.meta.url),
  rare: () => new URL("./rare.m4a", import.meta.url),
  grail: () => new URL("./grail.m4a", import.meta.url),
}

export type RevealPlayer = {
  /** `origin` is T0 on the clock of `performance.now()`. It may lie in the past. */
  play(origin: number): RevealPlayback | undefined
}
export type RevealPlayback = {
  /** Fades while the coin travels to the result. */
  leave(): void
  /** Resolves when it is silent. */
  stop(): Promise<void>
}

export async function fetchReveal(tier: TierId, signal: AbortSignal) {
  const response = await fetch(files[tier](), { signal })
  return response.ok ? response.arrayBuffer() : undefined
}

export async function decodeReveal(context: AudioContext, file: ArrayBuffer) {
  // Decoding takes the bytes away, and another context may need them again.
  return revealPlayer(context, await context.decodeAudioData(file.slice(0)))
}

export function revealPlayer(context: AudioContext, sound: AudioBuffer): RevealPlayer {
  const first = startOf(sound.getChannelData(0), sound.sampleRate)

  function fade(gain: AudioParam, seconds: number) {
    const { currentTime } = context
    gain.setValueAtTime(1, currentTime)
    gain.linearRampToValueAtTime(0, currentTime + seconds)
  }

  return {
    play(origin) {
      const offset = heardOffset(
        {
          currentTime: context.currentTime,
          now: performance.now() / 1000,
          latency: context.outputLatency || context.baseLatency || 0,
        },
        context.getOutputTimestamp?.(),
      )
      const start = join(origin / 1000 + offset, context.currentTime, sound.duration - first)
      if (!start) return
      // One gain for each thing that can happen to the sound, so that they can overlap without a step.
      const [entrance, exit, output] = [
        context.createGain(),
        context.createGain(),
        context.createGain(),
      ]
      const source = context.createBufferSource()
      source.buffer = sound
      source.connect(entrance).connect(exit).connect(output).connect(context.destination)
      if (start.rise) {
        entrance.gain.setValueAtTime(0, start.when)
        entrance.gain.linearRampToValueAtTime(1, start.when + start.rise)
      }
      source.start(start.when, first + start.offset)
      return {
        leave: () => fade(exit.gain, soundTail / 1000),
        async stop() {
          fade(output.gain, stopSeconds)
          // One more step of `currentTime`, which the fade has to reach before the context may stop.
          await new Promise((resolve) => setTimeout(resolve, stopSeconds * 1000 + 20))
          source.stop()
          output.disconnect()
        },
      }
    },
  }
}
