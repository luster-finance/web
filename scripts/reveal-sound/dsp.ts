// The signal processing behind render.ts. Everything here is deterministic: the same input gives the same samples.

export const rate = 44_100

export type Stereo = [Float64Array, Float64Array]

export const silence = (seconds: number): Stereo => {
  const length = Math.ceil(seconds * rate)
  return [new Float64Array(length), new Float64Array(length)]
}
export const decibels = (level: number) => 10 ** (level / 20)
export const level = (gain: number) => 20 * Math.log10(Math.max(gain, 1e-9))
export const peakOf = (signal: Stereo) =>
  signal.reduce((peak, side) => side.reduce((p, value) => Math.max(p, Math.abs(value)), peak), 0)

/** Reads 16 and 24 bit PCM. A mono file sounds on both sides. */
export function readWave(bytes: Uint8Array): Stereo {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const name = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4))
  let channels = 0
  let bits = 0
  for (let at = 12; at + 8 <= bytes.length;) {
    const size = view.getUint32(at + 4, true)
    if (name(at) === "fmt ") {
      channels = view.getUint16(at + 10, true)
      if (view.getUint32(at + 12, true) !== rate) throw new Error("Expected 44.1 kHz")
      bits = view.getUint16(at + 22, true)
    } else if (name(at) === "data") {
      const width = bits / 8
      const frames = Math.floor(Math.min(size, bytes.length - at - 8) / (width * channels))
      const read = (frame: number, channel: number) => {
        const index = at + 8 + (frame * channels + channel) * width
        if (bits === 16) return view.getInt16(index, true) / 2 ** 15
        if (bits === 24)
          return ((view.getInt8(index + 2) << 16) | view.getUint16(index, true)) / 2 ** 23
        throw new Error(`Unsupported ${bits} bit samples`)
      }
      const side = (channel: number) =>
        Float64Array.from({ length: frames }, (_, i) => read(i, channel))
      const left = side(0)
      return [left, channels > 1 ? side(1) : left]
    }
    at += 8 + size + (size % 2)
  }
  throw new Error("No samples in the file")
}

type Biquad = readonly [b0: number, b1: number, b2: number, a1: number, a2: number]

function biquad(signal: Float64Array, [b0, b1, b2, a1, a2]: Biquad) {
  let x1 = 0
  let x2 = 0
  let y1 = 0
  let y2 = 0
  return signal.map((x) => {
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
    x2 = x1
    x1 = x
    y2 = y1
    y1 = y
    return y
  })
}

function coefficients(kind: "low" | "high" | "band", frequency: number, q: number): Biquad {
  const w = (2 * Math.PI * frequency) / rate
  const cos = Math.cos(w)
  const alpha = Math.sin(w) / (2 * q)
  const a0 = 1 + alpha
  const b =
    kind === "low"
      ? [(1 - cos) / 2, 1 - cos, (1 - cos) / 2]
      : kind === "high"
        ? [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2]
        : [alpha, 0, -alpha]
  return [b[0]! / a0, b[1]! / a0, b[2]! / a0, (-2 * cos) / a0, (1 - alpha) / a0]
}

export const filter = (
  signal: Stereo,
  kind: "low" | "high" | "band",
  frequency: number,
  q = Math.SQRT1_2,
): Stereo => {
  const set = coefficients(kind, frequency, q)
  return [biquad(signal[0], set), biquad(signal[1], set)]
}

/** Lifts or lowers a band by `gain` (dB). */
export function bell(signal: Stereo, frequency: number, gain: number, q = 0.9): Stereo {
  const a = 10 ** (gain / 40)
  const w = (2 * Math.PI * frequency) / rate
  const alpha = Math.sin(w) / (2 * q)
  const a0 = 1 + alpha / a
  const set: Biquad = [
    (1 + alpha * a) / a0,
    (-2 * Math.cos(w)) / a0,
    (1 - alpha * a) / a0,
    (-2 * Math.cos(w)) / a0,
    (1 - alpha / a) / a0,
  ]
  return [biquad(signal[0], set), biquad(signal[1], set)]
}

/** In place, radix 2. */
function fft(re: Float64Array, im: Float64Array, inverse = false) {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      ;[re[i], re[j]] = [re[j]!, re[i]!]
      ;[im[i], im[j]] = [im[j]!, im[i]!]
    }
  }
  for (let size = 2; size <= n; size *= 2) {
    const angle = ((inverse ? 2 : -2) * Math.PI) / size
    const half = size / 2
    const cos = Float64Array.from({ length: half }, (_, k) => Math.cos(angle * k))
    const sin = Float64Array.from({ length: half }, (_, k) => Math.sin(angle * k))
    for (let i = 0; i < n; i += size) {
      for (let k = 0; k < half; k++) {
        const a = i + k
        const b = a + half
        const r = re[b]! * cos[k]! - im[b]! * sin[k]!
        const m = re[b]! * sin[k]! + im[b]! * cos[k]!
        re[b] = re[a]! - r
        im[b] = im[a]! - m
        re[a]! += r
        im[a]! += m
      }
    }
  }
  if (inverse)
    for (let i = 0; i < n; i++) {
      re[i]! /= n
      im[i]! /= n
    }
}

function convolve(signal: Float64Array, response: Float64Array) {
  const size = 2 ** Math.ceil(Math.log2(signal.length + response.length))
  const pad = (from: Float64Array) => {
    const to = new Float64Array(size)
    to.set(from)
    return to
  }
  const [ar, ai, br, bi] = [
    pad(signal),
    new Float64Array(size),
    pad(response),
    new Float64Array(size),
  ]
  fft(ar, ai)
  fft(br, bi)
  for (let i = 0; i < size; i++) {
    const r = ar[i]! * br[i]! - ai[i]! * bi[i]!
    ai[i] = ar[i]! * bi[i]! + ai[i]! * br[i]!
    ar[i] = r
  }
  fft(ar, ai, true)
  return ar.subarray(0, signal.length)
}

/** A hall made of decaying noise: each side has its own, so the tail is wide. `seconds` is the time to fall by 60 dB. */
export function hall(signal: Stereo, seconds: number, random: () => number): Stereo {
  const length = Math.ceil(seconds * 1.1 * rate)
  const start = Math.round(0.018 * rate)
  const response = () => {
    const noise = new Float64Array(length)
    for (let i = start; i < length; i++)
      noise[i] = (random() * 2 - 1) * 10 ** ((-3 * (i - start)) / (seconds * rate))
    return noise
  }
  const tone = filter(filter([response(), response()], "high", 220), "low", 6500)
  const energy = Math.sqrt(tone[0].reduce((sum, value) => sum + value * value, 0))
  return [0, 1].map((side) =>
    convolve(signal[side]!, tone[side]!).map((value) => value / energy),
  ) as Stereo
}

/** Keeps every sample under `ceiling`. The gain starts to move `ahead` seconds early, so no edge is cut. */
export function limit(signal: Stereo, ceiling: number, ahead = 0.003, release = 0.09): Stereo {
  const length = signal[0].length
  const window = Math.round(ahead * rate)
  const wanted = new Float64Array(length + window).fill(1)
  for (let i = 0; i < length; i++)
    wanted[i] = Math.min(
      1,
      ceiling / Math.max(1e-9, Math.abs(signal[0][i]!), Math.abs(signal[1][i]!)),
    )
  // The lowest gain wanted within the window, then its mean over the window: a ramp that arrives in time.
  const lowest = new Float64Array(length + window)
  const queue: number[] = []
  let head = 0
  for (let i = length + window - 1; i >= 0; i--) {
    while (queue.length > head && wanted[queue.at(-1)!]! >= wanted[i]!) queue.pop()
    queue.push(i)
    while (queue[head]! > i + window) head++
    lowest[i] = wanted[queue[head]!]!
  }
  const rise = 1 - Math.exp(-1 / (release * rate))
  let held = 1
  for (let i = 0; i < lowest.length; i++) {
    held = Math.min(lowest[i]!, held + (1 - held) * rise)
    lowest[i] = held
  }
  let sum = window
  const gain = new Float64Array(length)
  for (let i = 0; i < length; i++) {
    sum += lowest[i]! - (i >= window ? lowest[i - window]! : 1)
    gain[i] = sum / window
  }
  const limited = signal.map((side) =>
    side.map((value, i) => Math.max(-ceiling, Math.min(ceiling, value * gain[i]!))),
  )
  return limited as Stereo
}

/** The loudest 400 ms in LUFS (ITU-R BS.1770, no gate). */
export function loudest(signal: Stereo) {
  const k = (side: Float64Array) => {
    const shelf = (() => {
      const f = 1681.974450955533
      const g = 3.999843853973347
      const q = 0.7071752369554196
      const w = Math.tan((Math.PI * f) / rate)
      const vh = 10 ** (g / 20)
      const vb = vh ** 0.4996667741545416
      const a0 = 1 + w / q + w * w
      return [
        (vh + (vb * w) / q + w * w) / a0,
        (2 * (w * w - vh)) / a0,
        (vh - (vb * w) / q + w * w) / a0,
        (2 * (w * w - 1)) / a0,
        (1 - w / q + w * w) / a0,
      ] as const
    })()
    const w = Math.tan((Math.PI * 38.13547087602444) / rate)
    const q = 0.5003270373238773
    const a0 = 1 + w / q + w * w
    return biquad(biquad(side, shelf), [1, -2, 1, (2 * (w * w - 1)) / a0, (1 - w / q + w * w) / a0])
  }
  const [left, right] = signal.map(k) as Stereo
  const window = Math.round(0.4 * rate)
  let sum = 0
  let most = 0
  let at = 0
  for (let i = 0; i < left.length; i++) {
    sum += left[i]! ** 2 + right[i]! ** 2
    if (i >= window) sum -= left[i - window]! ** 2 + right[i - window]! ** 2
    if (sum > most) {
      most = sum
      at = i
    }
  }
  return {
    lufs: -0.691 + 10 * Math.log10(Math.max(1e-12, most / window)),
    start: (at - window) / rate,
  }
}
