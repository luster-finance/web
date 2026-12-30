// Plays what the engine asks for. The only file here that touches Web Audio.
import { decibels, restFade, type Sound, type Voice } from "./engine"
import type { Material } from "./material"

const hushSeconds = 0.01
/** A fade this close may have begun on the audio thread, which runs ahead of `currentTime`. */
const fadeMargin = 0.003
/** Past this the two clocks have parted, because the context was suspended or the page slept. */
const clockSlip = 0.025
const clockSink = 0.0001
/** Grains that would lift the tear over this stay silent. The limit is -3 dBFS, and the browser may round otherwise. */
const ceiling = decibels(-4)
/** The closing rip never stays silent. It starts up to this many steps (seconds) later instead. */
const ripStep = 0.001
const ripSteps = 80

export type TearPlayer = {
  play(voices: Voice[]): void
  /** Fades what is sounding and drops what is still to come. Resolves when it is silent. */
  hush(): Promise<void>
}

/** What is due, sample by sample, as the browser will add it up. It goes round every second, longer than any sound. */
function schedule(sampleRate: number, materialRate: number) {
  const due = new Float32Array(sampleRate)
  let cleared = 0

  function each(
    samples: Float32Array,
    { rate, gain }: Sound,
    at: number,
    visit: (index: number, value: number) => boolean,
  ) {
    const start = at * sampleRate
    const step = (rate * materialRate) / sampleRate
    for (let i = Math.ceil(start); ; i++) {
      const position = (i - start) * step
      const index = Math.floor(position)
      if (index + 1 >= samples.length) return true
      const value = samples[index] + (samples[index + 1] - samples[index]) * (position - index)
      if (!visit(i % sampleRate, value * gain)) return false
    }
  }

  return {
    /** Forgets what is over at `time` (seconds). */
    pass(time: number) {
      const end = Math.floor(time * sampleRate)
      for (let i = Math.max(cleared, end - sampleRate); i < end; i++) due[i % sampleRate] = 0
      cleared = Math.max(cleared, end)
    },
    /** Forgets what was due from `time` on. */
    drop(time: number) {
      const from = Math.ceil(time * sampleRate)
      for (let i = from; i < cleared + sampleRate; i++) due[i % sampleRate] = 0
    },
    fits: (samples: Float32Array, sound: Sound, at: number) =>
      each(samples, sound, at, (i, value) => Math.abs(due[i] + value) <= ceiling),
    add(samples: Float32Array, sound: Sound, at: number) {
      each(samples, sound, at, (i, value) => {
        due[i] += value
        return true
      })
    },
  }
}

/** The voices are on the clock of `performance.now()`. */
export function tearPlayer(context: AudioContext, material: Material): TearPlayer {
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
  const plan = schedule(context.sampleRate, material.sampleRate)

  /** Seconds from `performance.now()` to the audio clock. `currentTime` moves in steps and trails the real time, so the
   * furthest ahead is the closest. It sinks a little each time, in case the clocks drift. */
  function clockOffset() {
    const offset = context.currentTime - performance.now() / 1000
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

  function start(sound: Sound, samples: Float32Array, buffer: AudioBuffer, at: number) {
    plan.add(samples, sound, at)
    const source = context.createBufferSource()
    const gain = through(sound.sample === "rip" ? output : bus)
    source.buffer = buffer
    source.playbackRate.value = sound.rate
    gain.gain.value = sound.gain
    source.connect(gain)
    source.start(at)
  }

  return {
    play(voices) {
      if (!voices.length) return
      const offset = clockOffset()
      plan.pass(context.currentTime)
      const timeOf = ({ at }: Voice) => Math.max(offset + at / 1000, context.currentTime)
      // The rip always sounds, so it goes first and the grains around it find what room is left.
      for (const voice of voices) {
        if (voice.sample !== "rip") continue
        const take = Math.floor(voice.take * rips.length)
        const samples = material.rips[take]
        let at = timeOf(voice)
        // Grains of earlier frames may already sound. A few milliseconds on, their peaks no longer meet.
        for (let i = 0; i < ripSteps && !plan.fits(samples, voice, at); i++) at += ripStep
        start(voice, samples, rips[take], at)
      }
      for (const voice of voices) {
        if (voice.sample === "rip") continue
        const at = timeOf(voice)
        if (voice.sample === "rest") rest(at)
        else if (plan.fits(material.grains[voice.sample], voice, at))
          start(voice, material.grains[voice.sample], grains[voice.sample], at)
      }
    },
    async hush() {
      const fading = output
      output = through(context.destination)
      bus = through(output)
      const { currentTime } = context
      plan.drop(currentTime + hushSeconds)
      fading.gain.setValueAtTime(1, currentTime)
      fading.gain.linearRampToValueAtTime(0, currentTime + hushSeconds)
      // One more step of `currentTime`, which the fade has to reach before the context may stop.
      await new Promise((resolve) => setTimeout(resolve, hushSeconds * 1000 + 20))
      fading.disconnect()
    },
  }
}
