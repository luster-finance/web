/** In-place radix-2 FFT. */
export function fft(re: Float64Array, im: Float64Array) {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      ;[re[i], re[j]] = [re[j], re[i]]
      ;[im[i], im[j]] = [im[j], im[i]]
    }
  }
  for (let size = 2; size <= n; size *= 2) {
    const angle = (-2 * Math.PI) / size
    for (let start = 0; start < n; start += size)
      for (let k = 0; k < size / 2; k++) {
        const cos = Math.cos(angle * k)
        const sin = Math.sin(angle * k)
        const a = start + k
        const b = a + size / 2
        const r = re[b] * cos - im[b] * sin
        const i = re[b] * sin + im[b] * cos
        re[b] = re[a] - r
        im[b] = im[a] - i
        re[a] += r
        im[a] += i
      }
  }
}

/** Mean power spectrum (Hann, half overlap). */
export function spectrum(samples: Float32Array, size = 2048) {
  const power = new Float64Array(size / 2)
  const padded = new Float32Array(Math.max(size, samples.length) + size)
  padded.set(samples, size / 2)
  for (let start = 0; start + size <= padded.length; start += size / 2) {
    const re = new Float64Array(size)
    const im = new Float64Array(size)
    for (let i = 0; i < size; i++)
      re[i] = padded[start + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size))
    fft(re, im)
    for (let i = 0; i < size / 2; i++) power[i] += re[i] ** 2 + im[i] ** 2
  }
  return power
}

/** Power-weighted centre of the spectrum between 100 Hz and 20 kHz. */
export function centroid(power: Float64Array, sampleRate: number) {
  let total = 0
  let weighted = 0
  power.forEach((value, i) => {
    const hz = (i * sampleRate) / (power.length * 2)
    if (hz < 100 || hz > 20_000) return
    total += value
    weighted += value * hz
  })
  return total ? weighted / total : 0
}

/** Mean power per hertz of a band. */
export function band(power: Float64Array, sampleRate: number, from: number, to: number) {
  const values = [...power].filter((_, i) => {
    const hz = (i * sampleRate) / (power.length * 2)
    return hz >= from && hz < to
  })
  return values.reduce((a, b) => a + b, 0) / values.length
}

export const peakOf = (samples: Float32Array) =>
  samples.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0)
export const db = (value: number) => 20 * Math.log10(Math.max(value, 1e-9))
export const mean = (values: number[]) =>
  values.reduce((total, value) => total + value, 0) / values.length

/** Index of the last sample louder than -60 dBFS, or -1. */
export function lastLoud(samples: Float32Array, level = 0.001) {
  let i = samples.length - 1
  while (i >= 0 && Math.abs(samples[i]) <= level) i--
  return i
}
