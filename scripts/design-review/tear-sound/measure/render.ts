// Renders voices without a browser, the way player.ts asks Web Audio to.
import type { Voice } from "../engine"
import { biquad, gainOf, type Material } from "../material"
import { flatQ } from "../player"

export function addVoice(out: Float32Array, voice: Voice, material: Material) {
  const { sampleRate } = material
  const samples = voice.sample === "rip" ? material.rip : material.grains[voice.sample].samples
  const gain = gainOf(voice, material)
  const q = 10 ** (flatQ / 20)
  const low = voice.cutoff && biquad("lowpass", voice.cutoff, q, sampleRate)
  const high = biquad("highpass", voice.floor, q, sampleRate)
  const filter = (x: number) => (low ? high(low(x)) : x)
  const start = (voice.at / 1000) * sampleRate
  const length = (voice.length / 1000) * sampleRate
  const attack = (voice.attack / 1000) * sampleRate
  const release = (voice.release / 1000) * sampleRate
  for (let i = Math.ceil(start); i < start + length && i < out.length; i++) {
    const t = i - start
    const position = t * voice.rate
    const index = Math.floor(position)
    const a = samples[index] ?? 0
    const value = filter(a + ((samples[index + 1] ?? 0) - a) * (position - index))
    out[i] += value * gain * Math.min(1, t / attack, (length - t) / release)
  }
}

export function render(voices: Voice[], material: Material, seconds: number) {
  const out = new Float32Array(Math.ceil(seconds * material.sampleRate))
  for (const voice of voices) addVoice(out, voice, material)
  return out
}

export function wav(samples: Float32Array, sampleRate: number) {
  const bytes = Buffer.alloc(44 + samples.length * 4)
  bytes.write("RIFF", 0)
  bytes.writeUInt32LE(36 + samples.length * 4, 4)
  bytes.write("WAVEfmt ", 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(3, 20)
  bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(sampleRate, 24)
  bytes.writeUInt32LE(sampleRate * 4, 28)
  bytes.writeUInt16LE(4, 32)
  bytes.writeUInt16LE(32, 34)
  bytes.write("data", 36)
  bytes.writeUInt32LE(samples.length * 4, 40)
  samples.forEach((sample, i) => bytes.writeFloatLE(sample, 44 + i * 4))
  return bytes
}
